"""Settings de la aplicación cargados desde variables de entorno.

Pydantic Settings v2 con .env como fuente. Cualquier variable nueva
se agrega acá + en ``apps/backend/.env.example``.
"""

from __future__ import annotations

import ipaddress
import json
import re
import uuid
from functools import lru_cache
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, ValidationInfo, field_validator, model_validator
from pydantic_settings import (
    BaseSettings,
    NoDecode,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

from app.core.constants import DEFAULT_EMBEDDING_BATCH_SIZE, DEFAULT_EMBEDDING_MODEL
from app.core.llm_providers import (
    LLM_API_KEY_PREFIX,
    LlmProvider,
    _LlmApiKeysSource,
    validate_embedding_api_config,
    validate_llm_api_config,
    validate_provider_list,
)
from app.core.urls import validated_base_url

# La API de Mercado Pago (ADR-043): la única válida en production.
_MP_API_BASE_URL = "https://api.mercadopago.com"

__all__ = ["LLM_API_KEY_PREFIX", "LlmProvider", "Settings", "get_settings"]


# MAIL_FROM: una dirección pelada (persona@dominio.tld), sin nombre ni <>.
_PLAIN_ADDRESS = re.compile(r"[^@\s<>\"]+@[^@\s<>\"]+\.[^@\s<>\"]+")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        # alias y nombre de campo conviven (misma convención que app/schemas/base.py):
        # un campo con alias env (p.ej. cors_origins/CORS_ORIGINS) se puede setear por
        # cualquiera de los dos. Los tests setean varios campos por nombre de campo.
        populate_by_name=True,
        # Un error de validación no repite los valores recibidos: entre ellos hay
        # secretos (JWT_SECRET, credenciales de los proveedores de IA).
        hide_input_in_errors=True,
    )

    environment: Literal["development", "staging", "production"] = "development"

    # Database (Supabase en MVP, self-hosted en V2 — solo cambia el valor)
    database_url: str = Field(..., alias="DATABASE_URL")
    database_pool_size: int = Field(10, alias="DATABASE_POOL_SIZE")

    # Redis / Celery
    redis_url: str = Field(..., alias="REDIS_URL")
    celery_broker_url: str = Field("", alias="CELERY_BROKER_URL")
    celery_result_backend: str = Field("", alias="CELERY_RESULT_BACKEND")

    # Inferencia por API (ADR-028). ``llm_backend`` elige el cliente LLM: ``fake`` (el
    # default, determinista y sin red: dev y CI) o ``api`` (los proveedores de
    # ``LLM_PROVIDERS``). En production tiene que ser ``api`` (``_require_llm_api``).
    llm_backend: Literal["fake", "api"] = Field("fake", alias="LLM_BACKEND")
    # Proveedores en orden de prioridad: el primero es el principal y el resto, respaldo
    # (ADR-028 D2). Lista JSON en el env; vacía (``LLM_PROVIDERS=``) es sin proveedores.
    # ``NoDecode``: el string crudo llega a ``_parse_llm_providers``, que lo decodifica.
    llm_providers: Annotated[list[LlmProvider], NoDecode] = Field(
        default_factory=list, alias="LLM_PROVIDERS"
    )
    # Credencial de cada proveedor, por ``name``, de las variables ``LLM_API_KEY_<NAME>``
    # (las junta ``_LlmApiKeysSource``). Secretas: nunca van en ``LLM_PROVIDERS``, en
    # ``ynara.config.json`` ni en logs (regla #4b).
    llm_api_keys: dict[str, SecretStr] = Field(default_factory=dict)

    # Embeddings por API (ADR-028 D4): bge-m3 de ``EMBEDDING_DIM`` (1024) dimensiones,
    # servido por un proveedor compatible con OpenAI. ``embedding_backend`` elige el
    # cliente: ``fake`` (el default, determinista y sin red: dev y CI) o ``api``
    # (``ApiEmbeddingClient`` contra ``EMBEDDING_BASE_URL``). En production tiene que ser
    # ``api`` (``_require_embedding_api``).
    embedding_backend: Literal["fake", "api"] = Field("fake", alias="EMBEDDING_BACKEND")
    # URL base de la API del proveedor, con el ``/v1`` (``https``; ver
    # ``validated_base_url``). Vacía es sin proveedor.
    embedding_base_url: str = Field("", alias="EMBEDDING_BASE_URL")
    # Credencial del proveedor de embeddings. Secreta: nunca va en ``ynara.config.json``
    # ni en logs (regla #4b). Vacía es sin credencial.
    embedding_api_key: SecretStr = Field(SecretStr(""), alias="EMBEDDING_API_KEY")
    # Id del modelo en el proveedor: tiene que dar vectores de ``EMBEDDING_DIM``.
    embedding_model: str = Field(DEFAULT_EMBEDDING_MODEL, alias="EMBEDDING_MODEL")
    # Máximo de textos por request: una lista más larga se parte en varios requests.
    # Hasta 2048, el máximo de la API de Embeddings de OpenAI.
    embedding_batch_size: int = Field(
        DEFAULT_EMBEDDING_BATCH_SIZE, gt=0, le=2048, alias="EMBEDDING_BATCH_SIZE"
    )
    # Timeout por request del embedder (segundos), con backend ``api``. El chat toma el
    # de cada entrada de LLM_PROVIDERS (``timeout_s``) o PROVIDER_REQUEST_TIMEOUT_S.
    embedding_timeout_s: float = Field(30.0, gt=0, alias="EMBEDDING_TIMEOUT_S")

    # Cifrado de memoria a nivel campo (ADR-007 D3). Base64 de 32 bytes random
    # (`openssl rand -base64 32`). Vacío => el helper de crypto falla al primer
    # uso (no se importa la key al boot). NUNCA commitear (regla #2).
    memory_encryption_master_key: str = Field("", alias="MEMORY_ENCRYPTION_MASTER_KEY")

    # Auth
    jwt_secret: str = Field(..., alias="JWT_SECRET")
    # Allowlist de algoritmos HMAC (fail-fast en boot, no `str` libre): Ynara firma
    # con secret simétrico, así que solo HS* es válido. Un `str` libre permitía
    # `JWT_ALGORITHM=none` (bypass total de firma en PyJWT) o un asimétrico (RS*/ES*)
    # con secret corto, que dispara el patrón de algorithm-confusion CVE-2022-39227.
    # El `Literal` hace que un valor fuera del set rompa el arranque (mismo estilo
    # que `llm_backend`), cerrando el vector sin depender de validación en `verify_token`.
    jwt_algorithm: Literal["HS256", "HS384", "HS512"] = Field("HS256", alias="JWT_ALGORITHM")
    jwt_expire_minutes: int = Field(10080, alias="JWT_EXPIRE_MINUTES")
    # TTL del refresh token. Mayor que el access (30 dias por default). Se usa
    # el MISMO secret/alg que el access; el claim `type` separa los dominios.
    jwt_refresh_expire_minutes: int = Field(43200, alias="JWT_REFRESH_EXPIRE_MINUTES")
    # Reuse-detection de refresh a nivel familia (sid), retry-safe (item 1 de #142).
    # Ventana de gracia tras rotar un refresh: dentro de ella, un reenvio del MISMO
    # refresh (retry de red benigno, comun en mobile que perdio la respuesta) NO
    # revoca la familia — se trata como reintento idempotente. Fuera de la ventana,
    # un refresh ya rotado que resurge es replay/robo -> revoca la familia entera.
    auth_refresh_reuse_grace_seconds: int = Field(30, alias="AUTH_REFRESH_REUSE_GRACE_SECONDS")

    # Rate-limit / lockout del login (issue #63). Bucket por (ip, email_hash).
    # El estado vive solo en Redis (sin tablas). fail-OPEN: si Redis cae, el
    # login procede sin freno (baseline pre-#63), nunca se auto-DoSea.
    auth_login_max_attempts: int = Field(5, alias="AUTH_LOGIN_MAX_ATTEMPTS")
    auth_login_window_seconds: int = Field(900, alias="AUTH_LOGIN_WINDOW_SECONDS")
    auth_login_lockout_seconds: int = Field(900, alias="AUTH_LOGIN_LOCKOUT_SECONDS")
    # Rate-limit del register, por IP (el email aun no existe). Mas laxo.
    auth_register_max_attempts: int = Field(10, alias="AUTH_REGISTER_MAX_ATTEMPTS")
    auth_register_window_seconds: int = Field(3600, alias="AUTH_REGISTER_WINDOW_SECONDS")
    # Registro por invitación: con la variable prendida, el register exige un código con
    # cupo (tabla ``invite_codes``). Apagado por default: Ynara se comparte por link y el
    # registro queda abierto (sin beta cerrada). ``AUTH_INVITE_REQUIRED=true`` lo vuelve a
    # cerrar sin tocar código; apagado, el ``invite_code`` del body se ignora.
    auth_invite_required: bool = Field(False, alias="AUTH_INVITE_REQUIRED")
    # Ingreso con Google (ADR-032 D1). El Client ID del cliente OAuth web de Google Cloud:
    # es público (va también en la web), no hay client secret. Vacío = el ingreso con
    # Google está apagado (``POST /v1/auth/google`` responde 404).
    google_client_id: str = Field("", alias="GOOGLE_CLIENT_ID")
    # Secreto del mismo cliente OAuth (ADR-041 D1): solo lo usa el canje del código de Google
    # Calendar y el refresco del token. Nunca va a logs ni a respuestas (``SecretStr``).
    # Sin él, la integración de calendario está apagada (``available`` en ``false``).
    google_client_secret: SecretStr = Field(SecretStr(""), alias="GOOGLE_CLIENT_SECRET")
    # Rate-limit de /auth/google, por IP. Cada ingreso con Google pasa por acá (no solo el
    # alta), y una clase entera puede salir por la misma IP: más laxo que el register.
    # fail-OPEN si Redis cae (el uso único del token igual falla cerrado).
    auth_google_max_attempts: int = Field(30, gt=0, alias="AUTH_GOOGLE_MAX_ATTEMPTS")
    auth_google_window_seconds: int = Field(900, gt=0, alias="AUTH_GOOGLE_WINDOW_SECONDS")
    # Rate-limit de /auth/password/reset (ADR-034 D4), con dos buckets: por IP y hash del
    # mail, como el login, y por IP (freno a probar muchas cuentas). Contra adivinar un
    # código frenan sus 5 intentos. fail-OPEN si Redis cae (el código igual falla cerrado).
    auth_password_reset_max_attempts: int = Field(
        10, gt=0, alias="AUTH_PASSWORD_RESET_MAX_ATTEMPTS"
    )
    auth_password_reset_ip_max_attempts: int = Field(
        30, gt=0, alias="AUTH_PASSWORD_RESET_IP_MAX_ATTEMPTS"
    )
    auth_password_reset_window_seconds: int = Field(
        3600, gt=0, alias="AUTH_PASSWORD_RESET_WINDOW_SECONDS"
    )
    # Rate-limit de /auth/refresh, por (ip, sub). El refresh es rotacion legitima
    # frecuente (mobile que reconecta), asi que es MAS permisivo que el login: la
    # rama benign-retry del grace ya absorbe los reenvios sanos, este freno es solo
    # un techo contra abuso. fail-OPEN si Redis cae.
    auth_refresh_max_attempts: int = Field(30, alias="AUTH_REFRESH_MAX_ATTEMPTS")
    auth_refresh_window_seconds: int = Field(900, alias="AUTH_REFRESH_WINDOW_SECONDS")
    # Rate-limit de /chat y /chat/stream, por user_id. Decenas por minuto: cubre
    # un uso intensivo legitimo y frena scripting abusivo. fail-OPEN si Redis cae.
    chat_max_requests: int = Field(60, alias="CHAT_MAX_REQUESTS")
    chat_window_seconds: int = Field(60, alias="CHAT_WINDOW_SECONDS")
    # Tope diario de tokens del modelo por usuario (entrada + salida de todas las
    # llamadas de sus turnos), en el día de ``APP_TIMEZONE``. Lo chequean /chat y
    # /chat/stream ANTES de llamar al modelo, contra la tabla ``llm_usage_daily`` (no
    # Redis: un tope de gasto no puede ser fail-open). Finito a propósito: sin tope,
    # una sola persona puede generar un gasto sin techo.
    chat_daily_token_limit: int = Field(200_000, gt=0, alias="CHAT_DAILY_TOKEN_LIMIT")
    # Tope diario en plata por usuario (USD estimados con ``app/llm/pricing.py``, la caché
    # leída a su precio): reemplaza al de tokens para los modelos con precio, que queda
    # para los que no tienen (``app/services/usage.py``). Vacío lo apaga y vuelve al de
    # tokens para todo. Default 2 USD: unos 150 turnos a ~0,013 USD medidos en dev
    # (2026-12-08), con margen para turnos de agente más caros; la consolidación y el
    # clasificador también suman.
    chat_daily_cost_limit_usd: float | None = Field(2.0, gt=0, alias="CHAT_DAILY_COST_LIMIT_USD")
    # Clasificador del modo para ``mode: "auto"`` (ADR-030 D8, ADR-035 D7). Apagado por
    # Prendido por default (ADR-035, nota del 2026-12-08): el chat está siempre en
    # «Automático». Con false, un pedido ``auto`` responde con el modo de la sesión que
    # sigue o, sin sesión, con Vida, sin llamar al modelo para clasificar. La señal de
    # crisis va a Bienestar igual (es por patrones, no es el clasificador).
    mode_classifier_enabled: bool = Field(True, alias="MODE_CLASSIFIER_ENABLED")
    # Streaming real de /chat/stream (#598): el texto, el razonamiento y los ``step`` de
    # las tools salen mientras el turno corre. Con false, el endpoint vuelve al stream
    # cosmético de ADR-024 (corre el turno entero y re-trocea el texto). Interruptor de
    # operación, prendido por default.
    chat_stream_live: bool = Field(True, alias="CHAT_STREAM_LIVE")
    # Rate-limit de GET /v1/memory/export, por user_id. El endpoint mas caro
    # (descifra 3 capas sin paginar): pocas por hora alcanzan para un export
    # legitimo y cortan el abuso. fail-OPEN si Redis cae.
    memory_export_max_requests: int = Field(5, alias="MEMORY_EXPORT_MAX_REQUESTS")
    memory_export_window_seconds: int = Field(3600, alias="MEMORY_EXPORT_WINDOW_SECONDS")
    # Rate-limit de POST /v1/memory/wipe (execute), por user_id. Operacion DESTRUCTIVA e
    # irreversible: un techo bajo por hora corta el abuso/scripting sin molestar un wipe
    # legitimo (raro). El preview (?dry_run=true) NO se frena. fail-OPEN si Redis cae.
    memory_wipe_max_requests: int = Field(5, alias="MEMORY_WIPE_MAX_REQUESTS")
    memory_wipe_window_seconds: int = Field(3600, alias="MEMORY_WIPE_WINDOW_SECONDS")
    # Rate-limit de DELETE /v1/users/me (borrado de cuenta), por user_id. Cuenta CADA
    # intento, con la contraseña bien o mal: frena el brute force de la contraseña con un
    # access robado. Un borrado legitimo es uno solo; 5 por hora deja margen para
    # equivocarse al tipearla. fail-OPEN si Redis cae.
    account_delete_max_requests: int = Field(5, alias="ACCOUNT_DELETE_MAX_REQUESTS")
    account_delete_window_seconds: int = Field(3600, alias="ACCOUNT_DELETE_WINDOW_SECONDS")
    # Rate-limit de GET /v1/memory/search, por user_id. El search dispara el pipeline
    # caro embed por API (costo por token) -> ANN en CADA query; sin freno un
    # usuario autenticado podía saturarlo. Techo amplio (decenas por minuto) para no molestar
    # la búsqueda interactiva legítima y cortar solo el scripting abusivo. fail-OPEN si
    # Redis cae.
    memory_search_max_requests: int = Field(30, alias="MEMORY_SEARCH_MAX_REQUESTS")
    memory_search_window_seconds: int = Field(60, alias="MEMORY_SEARCH_WINDOW_SECONDS")
    # Rate-limit de /v1/sessions (issue #208), por user_id. UN bucket compartido por
    # list/get/close (las 3 son lecturas/ops baratas): default amplio para cubrir un
    # polling legitimo y solo cortar scripting abusivo. fail-OPEN si Redis cae.
    sessions_max_requests: int = Field(120, alias="SESSIONS_MAX_REQUESTS")
    sessions_window_seconds: int = Field(60, alias="SESSIONS_WINDOW_SECONDS")
    # Cierre por inactividad de las sesiones de chat: tras estos minutos sin turnos, la
    # conversacion se da por terminada. Un turno nuevo abre otra sesion y el beat
    # (``close_idle_sessions``) cierra la vieja y encola su memoria episodica.
    session_idle_close_minutes: int = Field(30, gt=0, alias="SESSION_IDLE_CLOSE_MINUTES")
    # Rate-limit de /v1/events (dominio Agenda, ADR-023), por user_id. UN bucket
    # compartido por las 4 rutas (list/create/patch/delete): default amplio para
    # cubrir el uso interactivo de la agenda y solo cortar scripting abusivo.
    # fail-OPEN si Redis cae.
    events_max_requests: int = Field(120, alias="EVENTS_MAX_REQUESTS")
    events_window_seconds: int = Field(60, alias="EVENTS_WINDOW_SECONDS")
    # Rate-limit de POST /v1/integrations/google-calendar/sync (ADR-041 D5), por usuario:
    # cada pedido llama a Google, así que el techo es bajo. fail-OPEN si Redis cae.
    google_calendar_sync_max_requests: int = Field(
        6, gt=0, alias="GOOGLE_CALENDAR_SYNC_MAX_REQUESTS"
    )
    google_calendar_sync_window_seconds: int = Field(
        600, gt=0, alias="GOOGLE_CALENDAR_SYNC_WINDOW_SECONDS"
    )
    # Rate-limit de conectar y desconectar (ADR-041), un bucket por usuario compartido: el
    # alta canjea un código en Google y el DELETE revoca; no son de uso repetido.
    google_calendar_link_max_requests: int = Field(
        10, gt=0, alias="GOOGLE_CALENDAR_LINK_MAX_REQUESTS"
    )
    google_calendar_link_window_seconds: int = Field(
        600, gt=0, alias="GOOGLE_CALENDAR_LINK_WINDOW_SECONDS"
    )
    # Rate-limit de /v1/tasks (dominio TAREAS, Fase D1), por user_id. UN bucket
    # compartido por list/patch/delete: default amplio para cubrir el uso
    # interactivo del dashboard "Hoy" y solo cortar scripting abusivo. Mismo criterio
    # que el bucket de events. fail-open si Redis cae.
    tasks_max_requests: int = Field(120, alias="TASKS_MAX_REQUESTS")
    tasks_window_seconds: int = Field(60, alias="TASKS_WINDOW_SECONDS")
    # Rate-limit de /v1/reminders (dominio Recordatorios), por user_id. UN bucket
    # compartido por las 4 rutas (list/create/patch/delete): default amplio para cubrir el
    # uso interactivo y solo cortar scripting abusivo. Mismo criterio que events/tasks.
    # fail-open si Redis cae.
    reminders_max_requests: int = Field(120, alias="REMINDERS_MAX_REQUESTS")
    reminders_window_seconds: int = Field(60, alias="REMINDERS_WINDOW_SECONDS")

    # Reverse-proxy / IP real del cliente (issue #151). El rate-limit anti-fuerza-bruta
    # cuenta por IP; detrás de Cloudflare Tunnel el peer que ve uvicorn es el conector
    # cloudflared (todos los clientes colapsan a una IP) -> el freno por IP se neutraliza.
    # FIX SEGURO: leer la IP real del header SOLO cuando el peer inmediato está en esta
    # allowlist de proxies confiables. Default VACÍO = no confiar ningún proxy = se usa el
    # peer host (comportamiento actual, cero riesgo). NUNCA confiar el header si el peer
    # NO está en la allowlist: un atacante spoofearía el header y se daría una IP nueva por
    # intento, evadiendo el rate-limit por completo (PEOR que el status quo).
    # ``NoDecode`` desactiva el JSON-decode que ``EnvSettingsSource`` aplicaría a un
    # ``list[str]`` (que crashea ante ``TRUSTED_PROXY_IPS=`` o ``=127.0.0.1,10.0.0.0/8``):
    # el string crudo del env llega tal cual al ``field_validator`` de abajo, que lo
    # splittea por comas. Así el formato del .env es human-friendly (una IP/CIDR o CSV).
    trusted_proxy_ips: Annotated[list[str], NoDecode] = Field(
        default_factory=list, alias="TRUSTED_PROXY_IPS"
    )
    real_ip_header: str = Field("CF-Connecting-IP", alias="REAL_IP_HEADER")

    # Observabilidad
    sentry_dsn: str = Field("", alias="SENTRY_DSN")
    sentry_traces_sample_rate: float = Field(0.0, ge=0.0, le=1.0, alias="SENTRY_TRACES_SAMPLE_RATE")
    # Nivel de los logs del backend (logger ``app``, ver ``app/core/logging_setup.py``).
    # Se acepta en minúsculas y vacío es el default (``_normalize_log_level``); un valor
    # fuera del set rompe el arranque, igual que ``jwt_algorithm``.
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        "INFO", alias="LOG_LEVEL"
    )

    # CORS — origins permitidos por el navegador. Se setea por entorno via
    # ``CORS_ORIGINS`` (CSV human-friendly, p.ej.
    # ``https://app.ynara.com,https://api.ynara.com``); el default es dev =
    # localhost. En production ``_reject_dev_config_in_prod`` falla el boot si
    # quedan origins de dev (localhost/127.0.0.1/::1), así que los dominios
    # reales del front son la fuente de verdad por entorno, no este default.
    # ``NoDecode`` desactiva el JSON-decode que ``EnvSettingsSource`` aplicaría a un
    # ``list[str]`` (que crashea ante ``CORS_ORIGINS=`` o ``=https://a.com,https://b.com``):
    # el string crudo del env llega tal cual al ``field_validator`` de abajo, que lo
    # splittea por comas (mismo patrón que ``trusted_proxy_ips``).
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "http://localhost:3000",
            "http://localhost:8081",
        ],
        alias="CORS_ORIGINS",
    )

    # Bootstrap de admins del panel interno (/v1/admin/*). CSV human-friendly de
    # UUIDs de usuarios que arrancan como admin ANTES de que exista la columna
    # ``users.is_admin`` poblada (huevo-y-la-gallina): ``get_current_admin`` gatea
    # contra ``user.is_admin OR str(user_id) in admin_bootstrap_ids``. Default VACÍO
    # = nadie es admin por bootstrap (solo los que tengan la flag en DB). ``NoDecode``
    # desactiva el JSON-decode que ``EnvSettingsSource`` aplicaría a un ``list[str]``
    # (que crashea ante ``ADMIN_BOOTSTRAP_IDS=`` o ``=uuid1,uuid2``): el string crudo
    # del env llega tal cual al ``field_validator`` de abajo, que lo splittea por comas
    # (mismo patrón que ``trusted_proxy_ips`` / ``cors_origins``).
    admin_bootstrap_ids: Annotated[list[str], NoDecode] = Field(
        default_factory=list, alias="ADMIN_BOOTSTRAP_IDS"
    )
    # Antigüedad máxima (minutos) del JWT para operar en /v1/admin/* (default 4h).
    admin_session_max_minutes: int = Field(240, gt=0, alias="ADMIN_SESSION_MAX_MINUTES")
    # Allowlist opcional de IPs/CIDRs habilitados para /v1/admin/*. Vacío = sin filtro IP.
    admin_allowed_ips: Annotated[list[str], NoDecode] = Field(
        default_factory=list, alias="ADMIN_ALLOWED_IPS"
    )

    @field_validator(
        "trusted_proxy_ips",
        "cors_origins",
        "admin_bootstrap_ids",
        "admin_allowed_ips",
        mode="before",
    )
    @classmethod
    def _split_csv_lists(cls, v: object) -> object:
        """Acepta CSV/vacío desde env para los 4 ``list[str]`` marcados con ``NoDecode``.

        ``trusted_proxy_ips`` / ``cors_origins`` / ``admin_bootstrap_ids`` /
        ``admin_allowed_ips`` usan ``NoDecode`` (desactiva el JSON-decode que
        ``EnvSettingsSource`` aplicaría a un ``list[str]``), así que el string crudo del
        env llega tal cual acá: un CSV human-friendly (``a,b,c``) o vacío (``=``) que,
        sin esta normalización, crashearía el boot (el parser esperaría un JSON-array).
        Convierte el string a lista (vacío -> ``[]``); una lista ya parseada (kwargs /
        JSON) pasa intacta — así los tests que pasan ``cors_origins=[...]`` por kwarg
        siguen funcionando.

        La validación de CONTENIDO la hacen los ``model_validator`` de después, por
        campo: IP/CIDR (``_validate_trusted_proxy_ips`` / ``_validate_admin_allowed_ips``),
        UUID (``_validate_admin_bootstrap_ids``) y rechazo de host de dev en prod
        (``_reject_dev_config_in_prod`` para CORS).
        """
        if isinstance(v, str):
            return [part.strip() for part in v.split(",") if part.strip()]
        return v

    @field_validator("chat_daily_cost_limit_usd", mode="before")
    @classmethod
    def _empty_cost_limit_is_off(cls, v: object) -> object:
        """``CHAT_DAILY_COST_LIMIT_USD=`` (vacío) apaga el tope en plata."""
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, v: object) -> object:
        """``LOG_LEVEL=info`` vale lo mismo que ``INFO``; vacío (``LOG_LEVEL=``) es el default.

        Sin esto los dos casos abortarían el boot. Un nivel que no existe sí lo aborta.
        """
        if isinstance(v, str):
            return v.strip().upper() or "INFO"
        return v

    @field_validator("llm_providers", mode="before")
    @classmethod
    def _parse_llm_providers(cls, v: object) -> object:
        """Decodifica el JSON de ``LLM_PROVIDERS``; vacío es sin proveedores.

        Una lista ya parseada (kwargs, en los tests) pasa intacta. El error de un JSON
        roto no repite el valor.
        """
        if not isinstance(v, str):
            return v
        if not v.strip():
            return []
        try:
            return json.loads(v)
        except json.JSONDecodeError:
            raise ValueError(
                "LLM_PROVIDERS no es JSON válido: va una lista de proveedores"
            ) from None

    @field_validator("embedding_base_url")
    @classmethod
    def _validate_embedding_base_url(cls, value: str) -> str:
        """``EMBEDDING_BASE_URL`` vacía queda vacía; si no, tiene que ser una URL base válida.

        Se valida aunque el backend sea ``fake``, como las de ``LLM_PROVIDERS``: una URL
        mal escrita frena el arranque en vez de aparecer recién al pasar a ``api``.
        """
        if not value.strip():
            return ""
        return validated_base_url(value)

    @field_validator("embedding_api_key")
    @classmethod
    def _strip_embedding_api_key(cls, value: SecretStr) -> SecretStr:
        """Sin espacios alrededor, como las ``LLM_API_KEY_<NAME>``; vacía cuenta como faltante."""
        return SecretStr(value.get_secret_value().strip())

    @field_validator("embedding_model")
    @classmethod
    def _strip_embedding_model(cls, value: str) -> str:
        """El id viaja tal cual al proveedor: sin espacios alrededor; vacío es faltante."""
        return value.strip()

    @field_validator("llm_providers")
    @classmethod
    def _reject_repeated_providers(cls, providers: list[LlmProvider]) -> list[LlmProvider]:
        """Fail-fast sobre la lista entera (lógica en ``validate_provider_list``)."""
        return validate_provider_list(providers)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """Suma ``_LlmApiKeysSource`` (las credenciales ``LLM_API_KEY_<NAME>``).

        El resto queda en el orden por default de pydantic-settings: kwargs, entorno,
        ``.env`` y secretos de archivo.
        """
        return (
            init_settings,
            env_settings,
            dotenv_settings,
            _LlmApiKeysSource(settings_cls, dotenv_settings, env_settings),
            file_secret_settings,
        )

    @model_validator(mode="after")
    def _default_celery_urls_to_redis(self) -> Settings:
        """Fallback: si las URLs de Celery no se setean, usar la de Redis.

        Mantiene una sola fuente de verdad para el broker/result-backend cuando el
        deploy no las define por separado. Un valor explícito SIEMPRE se respeta.

        Mutar ``self`` acá es el patrón idiomático de los ``model_validator(mode=
        'after')`` de Pydantic v2 (el validator corre sobre la instancia ya
        construida y devuelve ``self``): NO es una violación de inmutabilidad —
        ocurre durante la construcción del modelo, antes de que el objeto se
        exponga al resto de la app.
        """
        if not self.celery_broker_url:
            self.celery_broker_url = self.redis_url
        if not self.celery_result_backend:
            self.celery_result_backend = self.redis_url
        return self

    @model_validator(mode="after")
    def _reject_weak_jwt_secret_in_prod(self) -> Settings:
        """Fail-fast: en production el JWT_SECRET no puede ser débil ni placeholder.

        Un secret débil o conocido permite forjar tokens y suplantar a cualquier
        usuario. En development/staging se permite para no meter fricción.
        """
        if self.environment == "production":
            weak = {"", "cambiar-en-produccion", "secret", "changeme"}
            if self.jwt_secret in weak or len(self.jwt_secret) < 32:
                raise ValueError(
                    "JWT_SECRET débil o placeholder en production: mínimo 32 chars; "
                    "generar con `openssl rand -base64 48`"
                )
        return self

    @model_validator(mode="after")
    def _reject_dev_config_in_prod(self) -> Settings:
        """Fail-fast: en production rechaza CORS dev y exige la master key de cifrado.

        (a) ``cors_origins`` con ``localhost``/``127.0.0.1``: exponer un origin de dev
            en production abriría la API a un front local del atacante (CORS es la
            barrera del navegador contra requests cross-origin con credenciales). El
            ``# TODO: ajustar a dominios reales`` del default deja de ser opcional en
            prod: si quedó sin ajustar, el boot falla en vez de servir inseguro.
            ``cors_origins`` VACÍO (p.ej. ``CORS_ORIGINS=``) también falla: una lista
            vacía pasa el chequeo de ``any(...)`` (no hay origins de dev que detectar)
            pero deja la API sin política CORS configurada, lo que es mala config en
            prod — se exige explicitar los dominios reales del front.

        (b) ``MEMORY_ENCRYPTION_MASTER_KEY`` vacía: sin la key el cifrado de memoria
            (ADR-007) no funciona y el helper de crypto recién falla al PRIMER uso (un
            chat que escribe memoria), no al boot. En prod adelantamos ese fallo al
            arranque (fail-fast) para no descubrir la mala config en caliente.

        En development/staging NO rompe: el default de ``cors_origins`` ES localhost y
        la master key suele estar vacía en dev (sin fricción, igual que el JWT secret).
        """
        if self.environment == "production":
            # CORS vacío en prod: ``any(...)`` sobre lista vacía es False (no detecta
            # origins de dev), así que sin este chequeo previo el boot pasaría con CERO
            # origins. Eso es mala config (la API queda sin política CORS): se exige
            # explicitar los dominios reales del front en vez de bootear inseguro.
            if not self.cors_origins:
                raise ValueError(
                    "CORS_ORIGINS vacío en production: configurar los dominios reales "
                    "del front (p.ej. https://app.ynara.com)"
                )
            # Hostname EXACTO (urlsplit), no substring: así un dominio prod legítimo
            # que contenga 'localhost' como substring (p.ej. localhost-staging.x.com)
            # no da falso positivo. Igual falla cerrado ante el origin de dev real.
            dev_hosts = {"localhost", "127.0.0.1", "::1"}
            if any(urlsplit(origin).hostname in dev_hosts for origin in self.cors_origins):
                raise ValueError(
                    "CORS_ORIGINS contiene un origin de desarrollo (localhost/127.0.0.1) "
                    "en production: ajustar a los dominios reales del front"
                )
            if not self.memory_encryption_master_key:
                raise ValueError(
                    "MEMORY_ENCRYPTION_MASTER_KEY vacía en production: el cifrado de "
                    "memoria (ADR-007) la requiere; generar con `openssl rand -base64 32`"
                )
        return self

    @model_validator(mode="after")
    def _validate_trusted_proxy_ips(self) -> Settings:
        """Fail-fast: cada entry de ``trusted_proxy_ips``/``admin_allowed_ips`` es IP/CIDR."""
        for env_name, entries in (
            ("TRUSTED_PROXY_IPS", self.trusted_proxy_ips),
            ("ADMIN_ALLOWED_IPS", self.admin_allowed_ips),
        ):
            for entry in entries:
                try:
                    ipaddress.ip_network(entry, strict=False)
                except ValueError as exc:
                    raise ValueError(
                        f"{env_name} contiene una entry inválida ({entry!r}): "
                        "cada valor debe ser un IP o CIDR parseable (p.ej. 127.0.0.1 o 10.0.0.0/8)"
                    ) from exc
        return self

    @model_validator(mode="after")
    def _validate_admin_bootstrap_ids(self) -> Settings:
        """Fail-fast: cada entry de ``admin_bootstrap_ids`` debe ser un UUID válido.

        El bootstrap de admin gobierna el acceso al panel interno (/v1/admin/*) antes de
        que ``users.is_admin`` esté poblado: una entry malformada que silenciosamente no
        matchee ningún ``user_id`` dejaría sin admin de arranque sin aviso. Validar al boot
        (consistente con los demás validators fail-fast del módulo) convierte una mala
        config en un error de arranque. Mismo estilo que ``_validate_trusted_proxy_ips``.
        """
        for entry in self.admin_bootstrap_ids:
            try:
                uuid.UUID(entry)
            except ValueError as exc:
                raise ValueError(
                    f"ADMIN_BOOTSTRAP_IDS contiene una entry inválida ({entry!r}): "
                    "cada valor debe ser un UUID parseable"
                ) from exc
        return self

    @model_validator(mode="after")
    def _require_llm_api(self) -> Settings:
        """Fail-fast de la inferencia por API (ADR-028 D7; lógica en ``llm_providers``)."""
        validate_llm_api_config(
            environment=self.environment,
            llm_backend=self.llm_backend,
            llm_providers=self.llm_providers,
            llm_api_keys=self.llm_api_keys,
        )
        return self

    @model_validator(mode="after")
    def _require_embedding_api(self) -> Settings:
        """Fail-fast de los embeddings por API (ADR-028 D7; lógica en ``llm_providers``)."""
        validate_embedding_api_config(
            environment=self.environment,
            embedding_backend=self.embedding_backend,
            embedding_base_url=self.embedding_base_url,
            embedding_api_key=self.embedding_api_key,
            embedding_model=self.embedding_model,
        )
        return self

    # ---------- Voz por API (ADR-029) ----------
    # Bloque contiguo a propósito (campos + validadores), al final de la clase: su
    # ``model_validator`` corre después de los demás. La lógica vive en
    # ``app/core/voice_providers.py`` y se importa adentro de cada validador, así este
    # bloque no toca los imports del módulo.
    #
    # Qué atiende cada sentido, por separado: ``off`` (el endpoint responde 503
    # ``voice_disabled``), ``fake`` (el default: determinista y sin red, dev y CI),
    # ``openai`` o ``elevenlabs`` (los proveedores por API). En production ``fake`` no
    # arranca (``_require_voice_api``); ``off`` sí.
    voice_stt_backend: Literal["off", "fake", "openai", "elevenlabs"] = Field(
        "fake", alias="VOICE_STT_BACKEND"
    )
    voice_tts_backend: Literal["off", "fake", "openai", "elevenlabs"] = Field(
        "fake", alias="VOICE_TTS_BACKEND"
    )
    # OpenAI: URL base con el ``/v1`` (``https``; ver ``validated_base_url``), credencial
    # secreta (nunca en ``ynara.config.json`` ni en logs, regla #4b), modelos de STT y de
    # TTS, la voz y las instrucciones de estilo del TTS. Las instrucciones solo se mandan
    # si no están vacías y el modelo las acepta: ``tts-1`` y ``tts-1-hd`` no las soportan
    # y con ellos se omiten (los ``gpt-4o-*-tts`` sí).
    voice_openai_base_url: str = Field("https://api.openai.com/v1", alias="VOICE_OPENAI_BASE_URL")
    voice_openai_api_key: SecretStr = Field(SecretStr(""), alias="VOICE_OPENAI_API_KEY")
    voice_openai_stt_model: str = Field("gpt-4o-mini-transcribe", alias="VOICE_OPENAI_STT_MODEL")
    voice_openai_tts_model: str = Field("gpt-4o-mini-tts", alias="VOICE_OPENAI_TTS_MODEL")
    voice_openai_tts_voice: str = Field("coral", alias="VOICE_OPENAI_TTS_VOICE")
    voice_openai_tts_instructions: str = Field(
        "Hablá en español rioplatense, con voseo, en un tono cálido y tranquilo.",
        alias="VOICE_OPENAI_TTS_INSTRUCTIONS",
    )
    # ElevenLabs: URL base, credencial secreta (header ``xi-api-key``), modelos de STT y
    # de TTS y el id de la voz (sin default: obligatorio si el TTS es ``elevenlabs``).
    voice_elevenlabs_base_url: str = Field(
        "https://api.elevenlabs.io/v1", alias="VOICE_ELEVENLABS_BASE_URL"
    )
    voice_elevenlabs_api_key: SecretStr = Field(SecretStr(""), alias="VOICE_ELEVENLABS_API_KEY")
    voice_elevenlabs_stt_model: str = Field("scribe_v2", alias="VOICE_ELEVENLABS_STT_MODEL")
    voice_elevenlabs_tts_model: str = Field(
        "eleven_multilingual_v2", alias="VOICE_ELEVENLABS_TTS_MODEL"
    )
    voice_elevenlabs_voice_id: str = Field("", alias="VOICE_ELEVENLABS_VOICE_ID")
    # Compartidos: idioma del audio (ISO 639-1) que se le pasa al STT, tope del audio
    # entrante, tope del texto a sintetizar (hasta 4096, el máximo de la API de speech
    # de OpenAI) y timeout por request a los proveedores de voz.
    #
    # Tope del audio: 2 MiB, lo que mide una toma hablada. La cuota del STT reserva los
    # segundos estimados por tamaño (2000 bytes por segundo), así que un solo upload no
    # puede reservar más de ~1050 s: alrededor de 5 minutos de Opus de un navegador
    # (~48 kbit/s). Con 10 MiB un solo pedido se comía el día entero de cuota.
    voice_language: str = Field("es", alias="VOICE_LANGUAGE")
    voice_max_audio_bytes: int = Field(2 * 1024 * 1024, gt=0, alias="VOICE_MAX_AUDIO_BYTES")
    voice_max_speech_chars: int = Field(2000, gt=0, le=4096, alias="VOICE_MAX_SPEECH_CHARS")
    voice_timeout_s: float = Field(30.0, gt=0, alias="VOICE_TIMEOUT_S")
    # Rate-limit de POST /v1/voice/transcriptions y POST /v1/voice/speech, por user_id,
    # un bucket por sentido. Cada turno hablado gasta uno de cada uno: 30 por minuto
    # cubre una conversación fluida y corta el scripting (el audio se paga por minuto).
    # fail-open si Redis cae.
    voice_stt_max_requests: int = Field(30, alias="VOICE_STT_MAX_REQUESTS")
    voice_stt_window_seconds: int = Field(60, alias="VOICE_STT_WINDOW_SECONDS")
    voice_tts_max_requests: int = Field(30, alias="VOICE_TTS_MAX_REQUESTS")
    voice_tts_window_seconds: int = Field(60, alias="VOICE_TTS_WINDOW_SECONDS")
    # Cuotas DIARIAS por user_id (``app/core/voice_quota.py``), con el día cortado a la
    # medianoche de Buenos Aires: segundos de audio transcripto (1800) y caracteres
    # sintetizados (20000). Se RESERVAN antes de llamar al proveedor (atómico: pedidos
    # en paralelo no pasan el tope) y la reserva se queda si la llamada falla. Los
    # segundos son los estimados por tamaño a 16 kbit/s, ajustados a los reales si el
    # proveedor los informa (los ``gpt-4o-*-transcribe`` cobran por tokens y no los
    # informan): con audio de bitrate bajo los reales pueden ser hasta ~2x lo estimado.
    # Tiene que entrar al menos un upload entero (``VOICE_MAX_AUDIO_BYTES`` / 2000 s).
    # Al llegar al tope el endpoint responde 429 ``voice_quota_exceeded`` hasta la
    # medianoche. fail-open si Redis cae: sin Redis no hay tope.
    voice_daily_audio_seconds: int = Field(1800, gt=0, alias="VOICE_DAILY_AUDIO_SECONDS")
    voice_daily_speech_chars: int = Field(20000, gt=0, alias="VOICE_DAILY_SPEECH_CHARS")
    # Plazo TOTAL de un request de voz, en segundos, contado desde que pasan los chequeos
    # con Redis (rate-limit y cuota): cubre la subida del audio del STT (corta con 408
    # ``voice_upload_timeout`` una subida lenta), la llamada al STT y, en el TTS, hasta
    # los headers del proveedor (504 ``voice_timeout``). ``VOICE_TIMEOUT_S`` es el
    # timeout de cada operación de red del cliente HTTP; este es el techo del request.
    voice_request_deadline_s: float = Field(60.0, gt=0, alias="VOICE_REQUEST_DEADLINE_S")

    @field_validator("voice_openai_base_url", "voice_elevenlabs_base_url")
    @classmethod
    def _validate_voice_base_url(cls, value: str) -> str:
        """Vacía queda vacía; si no, una URL base válida (lógica en ``voice_providers``)."""
        from app.core.voice_providers import validated_voice_base_url

        return validated_voice_base_url(value)

    @field_validator("voice_openai_api_key", "voice_elevenlabs_api_key")
    @classmethod
    def _strip_voice_api_key(cls, value: SecretStr) -> SecretStr:
        """Sin espacios alrededor, como ``EMBEDDING_API_KEY``; vacía cuenta como faltante."""
        return SecretStr(value.get_secret_value().strip())

    @field_validator(
        "voice_openai_stt_model",
        "voice_openai_tts_model",
        "voice_openai_tts_voice",
        "voice_openai_tts_instructions",
        "voice_elevenlabs_stt_model",
        "voice_elevenlabs_tts_model",
        "voice_elevenlabs_voice_id",
        "voice_language",
    )
    @classmethod
    def _strip_voice_text(cls, value: str) -> str:
        """Los ids viajan tal cual al proveedor: sin espacios alrededor; vacío es faltante."""
        return value.strip()

    @field_validator("google_client_id")
    @classmethod
    def _strip_google_client_id(cls, value: str) -> str:
        """Sin espacios alrededor: el ``aud`` del ID token se compara exacto."""
        return value.strip()

    @field_validator("google_client_secret")
    @classmethod
    def _strip_google_client_secret(cls, value: SecretStr) -> SecretStr:
        """Sin espacios alrededor: viaja tal cual a Google en el canje del código."""
        return SecretStr(value.get_secret_value().strip())

    @property
    def google_calendar_available(self) -> bool:
        """La integración con Google Calendar está prendida: hay Client ID y secreto (ADR-041)."""
        return bool(self.google_client_id) and bool(self.google_client_secret.get_secret_value())

    @model_validator(mode="after")
    def _require_voice_api(self) -> Settings:
        """Fail-fast de la voz por API (ADR-029; lógica en ``voice_providers``)."""
        from app.core.voice_providers import validate_voice_config

        validate_voice_config(self)
        return self

    # ---------- Mail de recuperación de la contraseña (ADR-034 D1) ----------
    # ``off`` (default: ``/auth/password/forgot`` responde 503), ``fake`` (guarda los mails
    # en memoria, para dev y tests) o ``smtp`` (Gmail con una contraseña de aplicación). En
    # production ``fake`` no arranca, y ``smtp`` exige usuario, contraseña y remitente.
    mail_backend: Literal["off", "fake", "smtp"] = Field("off", alias="MAIL_BACKEND")
    mail_smtp_host: str = Field("smtp.gmail.com", alias="MAIL_SMTP_HOST")
    # 587 con STARTTLS obligatorio: sin TLS el cliente no manda nada.
    mail_smtp_port: int = Field(587, gt=0, le=65535, alias="MAIL_SMTP_PORT")
    mail_smtp_user: str = Field("", alias="MAIL_SMTP_USER")
    # La contraseña de aplicación de la cuenta: un secreto (regla #2), nunca en logs.
    mail_smtp_password: SecretStr = Field(SecretStr(""), alias="MAIL_SMTP_PASSWORD")
    # Dirección del remitente. Con Gmail tiene que ser la de la cuenta (o un alias suyo).
    mail_from: str = Field("", alias="MAIL_FROM")
    # Por operación de socket, no total: un envío son ~7 (connect, EHLO, STARTTLS, EHLO,
    # login, envío, QUIT). Con 12 s el peor caso entra en el soft limit de las tasks (90 s).
    mail_timeout_s: float = Field(10.0, gt=0, le=12, alias="MAIL_TIMEOUT_S")
    # Rate-limit de /auth/password/forgot (ADR-034 D2): por el hash del mail, sin la IP,
    # para que nadie le llene la bandeja a otra persona desde muchas IPs, y por IP. Los
    # contadores suben exista o no la cuenta. fail-open si Redis cae.
    auth_password_forgot_max_attempts: int = Field(
        3, gt=0, alias="AUTH_PASSWORD_FORGOT_MAX_ATTEMPTS"
    )
    auth_password_forgot_ip_max_attempts: int = Field(
        10, gt=0, alias="AUTH_PASSWORD_FORGOT_IP_MAX_ATTEMPTS"
    )
    auth_password_forgot_window_seconds: int = Field(
        3600, gt=0, alias="AUTH_PASSWORD_FORGOT_WINDOW_SECONDS"
    )

    @field_validator("mail_smtp_host", "mail_smtp_user", "mail_from")
    @classmethod
    def _strip_mail_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("mail_smtp_password")
    @classmethod
    def _strip_mail_password(cls, value: SecretStr) -> SecretStr:
        """Sin espacios: Google muestra la contraseña de aplicación en grupos de 4."""
        return SecretStr("".join(value.get_secret_value().split()))

    @model_validator(mode="after")
    def _require_mail_config(self) -> Settings:
        """Fail-fast del mail: production sin ``fake`` y ``smtp`` con lo que necesita."""
        if self.environment == "production" and self.mail_backend == "fake":
            raise ValueError("MAIL_BACKEND=fake no se usa en production: off o smtp")
        if self.mail_backend == "smtp":
            missing = [
                alias
                for alias, value in (
                    ("MAIL_SMTP_HOST", self.mail_smtp_host),
                    ("MAIL_SMTP_USER", self.mail_smtp_user),
                    ("MAIL_SMTP_PASSWORD", self.mail_smtp_password.get_secret_value()),
                    ("MAIL_FROM", self.mail_from),
                )
                if not value
            ]
            if missing:
                raise ValueError(f"MAIL_BACKEND=smtp necesita {', '.join(missing)}")
            if not _PLAIN_ADDRESS.fullmatch(self.mail_from):
                # El nombre que se ve lo pone el mailer: acá va solo la dirección.
                raise ValueError("MAIL_FROM tiene que ser solo una dirección, sin nombre")
        return self

    # ---------- Avisos por Web Push (ADR-042) ----------
    # Claves VAPID del servidor, en base64url sin padding: la pública es el punto P-256 sin
    # comprimir (65 bytes, la que el navegador usa como ``applicationServerKey``) y la privada
    # el escalar de 32 bytes, un secreto (regla #2). ``VAPID_SUBJECT`` es el contacto que ven
    # los servicios de push: ``mailto:`` o una URL ``https://``. Las tres juntas o ninguna:
    # sin ellas los avisos están apagados (``GET /v1/push/config`` da ``public_key: null``).
    vapid_public_key: str = Field("", alias="VAPID_PUBLIC_KEY")
    vapid_private_key: SecretStr = Field(SecretStr(""), alias="VAPID_PRIVATE_KEY")
    vapid_subject: str = Field("", alias="VAPID_SUBJECT")
    # Rate-limit de ``POST /v1/push/test``, por user_id: cada pedido manda un aviso a todos
    # los dispositivos de la persona. fail-open si Redis cae.
    push_test_max_requests: int = Field(5, gt=0, alias="PUSH_TEST_MAX_REQUESTS")
    push_test_window_seconds: int = Field(300, gt=0, alias="PUSH_TEST_WINDOW_SECONDS")
    # Rate-limit de ``POST /v1/push/actions`` (los botones de un aviso), por IP: no tiene
    # sesión, el token de acción es la autorización. fail-open si Redis cae.
    push_action_max_requests: int = Field(30, gt=0, alias="PUSH_ACTION_MAX_REQUESTS")
    push_action_window_seconds: int = Field(60, gt=0, alias="PUSH_ACTION_WINDOW_SECONDS")

    @field_validator("vapid_public_key", "vapid_subject")
    @classmethod
    def _strip_vapid_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("vapid_private_key")
    @classmethod
    def _strip_vapid_private_key(cls, value: SecretStr) -> SecretStr:
        return SecretStr(value.get_secret_value().strip())

    @property
    def push_available(self) -> bool:
        """Los avisos por Web Push están prendidos: hay claves VAPID (ya validadas)."""
        return bool(self.vapid_public_key)

    @model_validator(mode="after")
    def _validate_vapid(self) -> Settings:
        """Fail-fast de VAPID: las tres o ninguna, y la pública sale de la privada.

        El error nunca incluye el valor de una clave.
        """
        from app.integrations.web_push_crypto import (
            InvalidKeyError,
            load_vapid_private_key,
            public_key_b64,
        )

        private = self.vapid_private_key.get_secret_value()
        values = (self.vapid_public_key, private, self.vapid_subject)
        if not any(values):
            return self
        if not all(values):
            raise ValueError(
                "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY y VAPID_SUBJECT van las tres juntas"
            )
        try:
            derived = public_key_b64(load_vapid_private_key(private))
        except InvalidKeyError:
            raise ValueError(
                "VAPID_PRIVATE_KEY tiene que ser el escalar P-256 de 32 bytes en base64url"
            ) from None
        if derived != self.vapid_public_key.rstrip("="):
            raise ValueError("VAPID_PUBLIC_KEY no corresponde a VAPID_PRIVATE_KEY")
        self.vapid_public_key = derived
        if not self.vapid_subject.startswith(("mailto:", "https://")):
            raise ValueError("VAPID_SUBJECT tiene que empezar con mailto: o https://")
        return self

    # ---------- Planes y cobro con Mercado Pago (ADR-043) ----------
    # Premium = solo más uso: los topes diarios de chat y voz de la cuenta Premium. Los de
    # la gratuita son los de siempre (``CHAT_DAILY_*``, ``VOICE_DAILY_*``). Cada uno vale
    # aunque el cobro esté apagado (así funciona el otorgamiento manual del admin) y tiene
    # que ser al menos el de la gratuita: si se configura uno menor, no arranca; si no se
    # configura y el de la gratuita se subió por encima del default, toma el de la gratuita.
    premium_chat_daily_token_limit: int = Field(
        600_000, gt=0, alias="PREMIUM_CHAT_DAILY_TOKEN_LIMIT"
    )
    # Vacío lo apaga, como ``CHAT_DAILY_COST_LIMIT_USD``: todo cuenta en tokens.
    premium_chat_daily_cost_limit_usd: float | None = Field(
        6.0, gt=0, alias="PREMIUM_CHAT_DAILY_COST_LIMIT_USD"
    )
    premium_voice_daily_audio_seconds: int = Field(
        5400, gt=0, alias="PREMIUM_VOICE_DAILY_AUDIO_SECONDS"
    )
    premium_voice_daily_speech_chars: int = Field(
        60_000, gt=0, alias="PREMIUM_VOICE_DAILY_SPEECH_CHARS"
    )
    # Interruptor de las ALTAS. Apagado (default): ``/v1/billing/checkout`` responde 404 y
    # nadie se suscribe. La baja, ``/sync``, el webhook y la reconciliación no dependen de
    # él sino de las credenciales (``billing_provider_configured``): apagar el cobro con
    # suscripciones vivas no deja a nadie sin poder darse de baja. Sin credenciales, todo
    # responde 404 y nadie le habla a Mercado Pago; ``/v1/billing/me`` responde igual.
    billing_enabled: bool = Field(False, alias="BILLING_ENABLED")
    # Access token de la cuenta vendedora de Mercado Pago y la clave secreta del webhook.
    # Secretos (regla #2): nunca en logs ni en respuestas. En production con el cobro
    # prendido, faltar cualquiera de los dos no arranca.
    mp_access_token: SecretStr = Field(SecretStr(""), alias="MP_ACCESS_TOKEN")
    mp_webhook_secret: SecretStr = Field(SecretStr(""), alias="MP_WEBHOOK_SECRET")
    # En production tiene que ser exactamente la API real (no se apunta el token a otro host).
    mp_api_base_url: str = Field(_MP_API_BASE_URL, alias="MP_API_BASE_URL")
    # Origen de la web: la vuelta del checkout es ``{WEB_APP_URL}/tu?plan=vuelta``. En
    # production con el cobro prendido tiene que ser https y no local.
    web_app_url: str = Field("http://localhost:3000", alias="WEB_APP_URL")
    # Precio de Premium por mes, en pesos. Vive acá y no en cada fila: va al preapproval.
    billing_premium_price_ars: int = Field(6900, gt=0, alias="BILLING_PREMIUM_PRICE_ARS")
    # Días de gracia sobre la fecha del próximo cobro: si el cobro de un mes se demora,
    # Premium sigue esos días hasta que Mercado Pago informe el pago.
    billing_grace_days: int = Field(3, ge=0, le=30, alias="BILLING_GRACE_DAYS")
    # Rate-limit de ``POST /v1/billing/checkout`` y ``/sync``, un bucket por usuario: cada
    # pedido le habla a Mercado Pago. La baja no se frena (Res. 316/2018: baja simple).
    # fail-open si Redis cae.
    billing_checkout_max_requests: int = Field(10, gt=0, alias="BILLING_CHECKOUT_MAX_REQUESTS")
    billing_checkout_window_seconds: int = Field(600, gt=0, alias="BILLING_CHECKOUT_WINDOW_SECONDS")

    @field_validator("premium_chat_daily_cost_limit_usd", mode="before")
    @classmethod
    def _empty_premium_cost_limit_is_off(cls, v: object) -> object:
        """``PREMIUM_CHAT_DAILY_COST_LIMIT_USD=`` (vacío) apaga el tope en plata de Premium."""
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("mp_access_token", "mp_webhook_secret")
    @classmethod
    def _strip_mp_secret(cls, value: SecretStr) -> SecretStr:
        """Sin espacios alrededor; vacío cuenta como faltante."""
        return SecretStr(value.get_secret_value().strip())

    @field_validator("mp_api_base_url", "web_app_url", mode="before")
    @classmethod
    def _empty_billing_url_is_default(cls, value: object, info: ValidationInfo) -> object:
        """Vacía (``WEB_APP_URL:-`` en el compose) es el default, no una URL inválida."""
        if isinstance(value, str) and not value.strip() and info.field_name is not None:
            return cls.model_fields[info.field_name].default
        return value

    @field_validator("mp_api_base_url", "web_app_url")
    @classmethod
    def _validate_billing_url(cls, value: str) -> str:
        """https con host (http solo local), sin ``/`` final, query ni credenciales."""
        return validated_base_url(value)

    @model_validator(mode="after")
    def _validate_plan_limits(self) -> Settings:
        """Cada tope de Premium es al menos el de la cuenta gratuita.

        Uno configurado menor no arranca. Uno con su default, menor porque se subió el de
        la gratuita, toma el de la gratuita: así subir un tope gratuito con el cobro apagado
        no rompe el arranque. Un tope en plata ``None`` (apagado) no tiene techo en plata.
        """
        pairs = (
            ("premium_chat_daily_token_limit", self.chat_daily_token_limit),
            ("premium_voice_daily_audio_seconds", self.voice_daily_audio_seconds),
            ("premium_voice_daily_speech_chars", self.voice_daily_speech_chars),
        )
        for name, free in pairs:
            if getattr(self, name) < free:
                if name in self.model_fields_set:
                    raise ValueError(f"{name.upper()} no puede ser menor que el de la gratuita")
                setattr(self, name, free)
        free_cost = self.chat_daily_cost_limit_usd
        premium_cost = self.premium_chat_daily_cost_limit_usd
        if premium_cost is not None and (free_cost is None or premium_cost < free_cost):
            if "premium_chat_daily_cost_limit_usd" in self.model_fields_set:
                raise ValueError(
                    "PREMIUM_CHAT_DAILY_COST_LIMIT_USD no puede ser menor que el de la gratuita"
                )
            self.premium_chat_daily_cost_limit_usd = free_cost
        return self

    @property
    def billing_provider_configured(self) -> bool:
        """Hay un access token de Mercado Pago: baja, sync y reconciliación pueden andar."""
        return bool(self.mp_access_token.get_secret_value())

    @model_validator(mode="after")
    def _require_billing_config(self) -> Settings:
        """En production: la API de Mercado Pago es la real y, con el cobro prendido, hay
        credenciales y una web pública (https, no local) para la vuelta del checkout.

        El error nunca incluye el valor de un secreto.
        """
        if self.environment != "production":
            return self
        if self.mp_api_base_url != _MP_API_BASE_URL:
            raise ValueError(f"En production MP_API_BASE_URL tiene que ser {_MP_API_BASE_URL}")
        if not self.billing_enabled:
            return self
        missing = [
            alias
            for alias, value in (
                ("MP_ACCESS_TOKEN", self.mp_access_token.get_secret_value()),
                ("MP_WEBHOOK_SECRET", self.mp_webhook_secret.get_secret_value()),
            )
            if not value
        ]
        if missing:
            raise ValueError(f"BILLING_ENABLED=true necesita {', '.join(missing)}")
        web = urlsplit(self.web_app_url)
        if web.scheme != "https" or _is_local_host(web.hostname or ""):
            raise ValueError("BILLING_ENABLED=true necesita WEB_APP_URL con https y no local")
        return self


def _is_local_host(host: str) -> bool:
    """``localhost`` (y sus subdominios) o una IP de loopback, privada o sin ruta."""
    host = host.lower().strip("[]")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_private or address.is_unspecified


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
