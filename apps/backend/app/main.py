"""Entrypoint de FastAPI.

Levanta la app, registra middlewares y monta routers de la API v1.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

import redis.asyncio as aioredis
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.api.v1 import (
    admin,
    auth,
    chat,
    devices,
    events,
    health,
    memory,
    modes,
    onboarding,
    reminders,
    sessions,
    tasks,
    today,
    users,
    voice,
)
from app.core.config import get_settings
from app.core.db_guard import guard_against_prod_db_in_dev
from app.core.deps import get_engine
from app.core.logging_setup import configure_logging
from app.core.observability import init_sentry
from app.core.request_id import REQUEST_ID_HEADER, RequestIdMiddleware
from app.core.token_store import RedisTokenStore
from app.llm.clients.factory import build_llm_clients, build_voice_clients
from app.llm.config import load_llm_config

# Logs en JSON de una línea con request_id, nivel por LOG_LEVEL. Import-time y antes
# de Sentry, para que los errores de arranque ya salgan con este formato. Idempotente:
# un reimport o ``uvicorn --reload`` no duplica el handler.
configure_logging(get_settings().log_level)

# Error tracking: no-op si no hay SENTRY_DSN. Antes de crear la app para
# capturar errores de startup. El before_send limpia PII (regla #4).
init_sentry()

# Headers de seguridad base que aplican a TODA respuesta, en cualquier
# environment. Valores fijos (no dependen de settings):
#   - X-Content-Type-Options: nosniff  -> el browser no adivina el MIME type.
#   - X-Frame-Options: DENY            -> no se puede embeber en un <iframe>.
#   - Referrer-Policy: no-referrer     -> nunca se filtra la URL de origen.
_BASE_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}
# HSTS: fuerza HTTPS por 1 año (incluyendo subdominios). SOLO en production:
# en dev/local se sirve por HTTP y un HSTS cacheado rompería el acceso local.
_HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains"

# CSP API-only + Permissions-Policy: la API devuelve JSON, no carga recursos, así
# que ``default-src 'none'`` (+ frame-ancestors/base-uri) es defensa en profundidad
# sin impacto en clientes JSON; Permissions-Policy desactiva APIs del browser que la
# API no usa. Se EXIMEN las rutas de docs interactivas (Swagger UI carga su propio
# JS/CSS): en dev existen y necesitan CSP relajada; en prod no existen (docs_url y
# openapi_url quedan en None), así que ahí la CSP estricta aplica a todo.
_CSP_HEADER_VALUE = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
_PERMISSIONS_POLICY_VALUE = "camera=(), microphone=(), geolocation=()"
_DOCS_PATHS = frozenset({"/docs", "/redoc", "/openapi.json"})


class SecurityHeadersMiddleware:
    """Middleware ASGI puro: inyecta los headers de seguridad en TODA respuesta.

    Implementado como ASGI puro (envuelve ``send`` y agrega los headers en el
    mensaje ``http.response.start``) en vez de ``BaseHTTPMiddleware`` a propósito:
    (1) no bufferea el body, así NO rompe el stream SSE de ``/chat/stream``;
    (2) cubre cualquier respuesta normal (2xx-4xx, incluidos 401/404/409/422/429).

    Los 3 headers base van siempre; ``Strict-Transport-Security`` solo cuando
    ``get_settings().environment == "production"``. El environment se lee en cada
    request vía ``get_settings()`` (lru_cache, O(1)): NO se captura un Settings a
    nivel de módulo (convención del repo); los tests parchean ``main.get_settings``.

    Limitación conocida y ACEPTADA: un 500 NO MANEJADO lo genera el
    ``ServerErrorMiddleware`` de Starlette, que está POR FUERA de los
    user-middlewares (este incluido), así que ese 500 crudo NO lleva estos headers.
    Se acepta el gap porque (a) un 500 es un texto plano genérico sin contenido del usuario
    sniffable/embebible, y (b) cubrirlo exigiría envolver por fuera del
    ``ServerErrorMiddleware`` o un handler de ``Exception`` que podría interferir con
    la captura de Sentry (``before_send``, regla #4) — riesgo que no compensa el bajo
    impacto de unos headers sobre un 500 genérico.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for header, value in _BASE_SECURITY_HEADERS.items():
                    headers[header] = value
                if get_settings().environment == "production":
                    headers["Strict-Transport-Security"] = _HSTS_HEADER_VALUE
                # CSP/Permissions-Policy salvo en las rutas de docs interactivas
                # (Swagger UI necesita cargar su JS/CSS; en prod esas rutas no existen).
                if scope["path"] not in _DOCS_PATHS:
                    headers["Content-Security-Policy"] = _CSP_HEADER_VALUE
                    headers["Permissions-Policy"] = _PERMISSIONS_POLICY_VALUE
            await send(message)

        await self.app(scope, receive, send_with_headers)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Hook de startup/shutdown.

    Construye los clientes LLM/embedder/reranker como singletons en
    ``app.state`` para que las deps de FastAPI los inyecten sin recrearlos
    por request.  La ``factory`` decide Fakes (dev/test, default) vs. clientes
    reales: con ``LLM_BACKEND=api``, un ``ResilientClient`` sobre un
    ``OpenAICompatClient`` por proveedor de ``LLM_PROVIDERS`` (ADR-028). El
    código pide los alias de modelo (``conversacional``/``agente``) y cada
    proveedor los traduce a su id de modelo.

    TODO: warm-up del LLM router, etc.

    Redis (issue #63): se construye UN solo cliente ``app.state.redis`` acá
    (reusable, cerrado en shutdown) y se envuelve en el ``RedisTokenStore``
    (``app.state.token_store``) que la blocklist + rate-limit consumen vía deps.
    ``health.check_redis`` reusa este mismo cliente (no abre uno por probe).
    """
    settings = get_settings()
    # Guard anti-prod (PRIMERA línea): si NO es producción y el DATABASE_URL
    # apunta a una DB de prod conocida (Supabase) sin opt-in explícito, abortar
    # el arranque ANTES de construir cualquier cliente o tocar la DB. No se
    # dispara en production, con YNARA_ALLOW_PROD_DB=1, ni bajo pytest.
    guard_against_prod_db_in_dev(
        environment=settings.environment,
        database_url=settings.database_url,
    )

    # startup — clientes como singletons. La factory gatea Fakes (dev/test) vs. el
    # ResilientClient sobre los proveedores de IA (api); el resto del stack no cambia.
    cfg = load_llm_config()
    (
        app.state.llm_client,
        app.state.embedder,
        app.state.reranker,
    ) = build_llm_clients(settings, cfg)
    # Voz (ADR-029): STT y TTS por separado, ``None`` si su backend es ``off``. Con un
    # proveedor real comparten un httpx.AsyncClient, que se cierra en el shutdown.
    app.state.voice = build_voice_clients(settings)
    app.state.speech_to_text = app.state.voice.speech_to_text
    app.state.text_to_speech = app.state.voice.text_to_speech

    # Redis singleton + token store (blocklist + rate-limit, issue #63). UN solo
    # cliente para toda la app: lo reusan las deps de auth y health.check_redis.
    app.state.redis = aioredis.from_url(settings.redis_url)
    app.state.token_store = RedisTokenStore(app.state.redis)

    yield

    # shutdown — liberar recursos. El llm_client puede ser un ResilientClient REAL
    # (un httpx.AsyncClient por proveedor de IA, ADR-028); aclose() cierra esos
    # connection pools (en dev/test es el no-op del Fake), evitando fuga de sockets.
    # El embedder por API (ApiEmbeddingClient) tiene su propio httpx.AsyncClient; el
    # embedder y el reranker se cierran defensivamente vía getattr (los Fakes, como el
    # reranker passthrough, no tienen aclose, igual que ClientPool.aclose). Redis se
    # cierra siempre.
    await app.state.llm_client.aclose()
    for _client in (app.state.embedder, app.state.reranker):
        _aclose = getattr(_client, "aclose", None)
        if _aclose is not None:
            await _aclose()
    await app.state.voice.aclose()
    await app.state.redis.aclose()
    # Engine de DB: get_engine() es lazy (lru_cache), así que sólo lo disponemos si
    # llegó a construirse (alguna request/health-probe lo materializó). dispose() cierra
    # el connection pool de asyncpg; sin esto, con pool_size>0 (session pooler / conexión
    # directa) cada restart de worker dejaría sockets colgados (con NullPool es inocuo).
    # El guard cache_info().currsize evita construir el engine sólo para destruirlo.
    if get_engine.cache_info().currsize:
        await get_engine().dispose()


app = FastAPI(
    title="Ynara API",
    version=__version__,
    description="API del asistente personal Ynara.",
    lifespan=lifespan,
    docs_url="/docs" if get_settings().environment != "production" else None,
    # openapi_url cerrado en prod junto con docs: no exponer el schema (superficie de
    # ataque) sin auth en una API privada. En dev queda abierto para Swagger.
    openapi_url="/openapi.json" if get_settings().environment != "production" else None,
    redoc_url=None,
)

# CORS: en producción solo los dominios de web/mobile.
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    # Explícito (no ``["*"]``): la API solo usa estos métodos/headers. Reduce la
    # superficie de preflight. Accept/Content-Language son CORS-safelisted (no hace
    # falta listarlos); Authorization y Content-Type (application/json) sí.
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    # X-Request-ID va y vuelve: la web puede mandar el suyo (sin listarlo, el
    # preflight falla y se cae el pedido entero) y leer el de la respuesta (no es
    # CORS-safelisted, el navegador se lo ocultaría al JS). Retry-After tampoco lo
    # es: sin exponerlo, la web no puede decir cuándo reintentar después de un 429.
    allow_headers=["Authorization", "Content-Type", REQUEST_ID_HEADER],
    expose_headers=[REQUEST_ID_HEADER, "Retry-After"],
)

# Security headers en cada respuesta normal (ver gap de 500-crudo en el docstring
# del middleware). CORS se agrega antes y sigue intacto: Starlette ejecuta los
# middlewares en orden inverso al de registro, así que este queda "por dentro" del
# de CORS y ninguno pisa los headers del otro.
app.add_middleware(SecurityHeadersMiddleware)

# Id del pedido (X-Request-ID): se registra último para quedar por fuera de CORS y de
# los headers de seguridad, así sus logs también llevan el id y el header sale en toda
# respuesta normal (mismo gap de 500-crudo que el middleware de arriba).
app.add_middleware(RequestIdMiddleware)

# Campos cuyo valor (``input``) JAMÁS debe ecoarse en un 422 (regla #4). El
# RequestValidationError de Pydantic adjunta el ``input`` que falló; para un
# password corto eso devolvería el password en claro al cliente (y a cualquier
# log que capture la response). Se scrubea por nombre de campo, no por ruta: es
# defensa en profundidad y aplica a cualquier endpoint que reciba estos campos.
# Issue #63: ``refresh_token`` / ``access_token`` se agregan para que un 422
# sobre /auth/refresh|logout no ecoe el token crudo (regla #4).
# ``invite_code``: el código de la beta funciona como una credencial de alta, así
# que un 422 del registro (por ejemplo, uno demasiado largo) tampoco lo devuelve.
_SENSITIVE_VALIDATION_FIELDS = frozenset(
    {"password", "password_hash", "refresh_token", "access_token", "invite_code"}
)
_VALIDATION_SCRUBBED = "[scrubbed]"

_JSON_SCALARS = (str, int, float, bool, type(None))


def _json_safe_ctx(ctx: dict[str, Any]) -> dict[str, Any]:
    """``ctx`` serializable: los valores que no son escalares JSON pasan a texto.

    Un ``field_validator`` que levanta ``ValueError`` deja la excepción misma en
    ``ctx["error"]``; ``JSONResponse`` no la sabe serializar y el 422 saldría como 500.
    """
    return {
        key: value if isinstance(value, _JSON_SCALARS) else str(value) for key, value in ctx.items()
    }


def _scrub_nested(value: Any) -> Any:
    """Copia de ``value`` con los campos sensibles tapados, en cualquier nivel.

    Hace falta porque algunos errores traen como ``input`` el objeto entero y no el
    campo: un ``missing`` (falta ``email``) devuelve todo el body, password incluido, y
    un validador de modelo tiene ``loc`` sin el nombre del campo.
    """
    if isinstance(value, dict):
        return {
            key: _VALIDATION_SCRUBBED
            if key in _SENSITIVE_VALIDATION_FIELDS
            else _scrub_nested(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_scrub_nested(item) for item in value]
    return value


@app.exception_handler(RequestValidationError)
async def _validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Devuelve el 422 de validación scrubbeando el eco de campos sensibles.

    Replica el shape default de FastAPI (``{"detail": [...]}``) pero reemplaza el
    ``input`` (y un ``ctx`` que pudiera copiarlo) de cualquier error cuyo último
    segmento de ``loc`` sea un campo sensible (``_SENSITIVE_VALIDATION_FIELDS``).
    Así un password corto da 422 sin filtrar el valor enviado (regla #4). En el
    resto de los errores, un ``input`` que sea el objeto entero (un ``missing``, un
    validador de modelo) sale con esos campos tapados, y el ``ctx`` se normaliza a
    valores serializables.
    """
    scrubbed: list[dict[str, Any]] = []
    for error in exc.errors():
        item = dict(error)
        loc = item.get("loc") or ()
        if loc and loc[-1] in _SENSITIVE_VALIDATION_FIELDS:
            if "input" in item:
                item["input"] = _VALIDATION_SCRUBBED
            # ``ctx`` puede contener el valor o un objeto no serializable; lo
            # dropeamos para no reintroducir el eco ni romper la serialización.
            item.pop("ctx", None)
        else:
            if isinstance(item.get("input"), dict | list):
                item["input"] = _scrub_nested(item["input"])
            if isinstance(item.get("ctx"), dict):
                item["ctx"] = _json_safe_ctx(item["ctx"])
        scrubbed.append(item)
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"detail": scrubbed},
    )


app.include_router(health.router, prefix="/v1", tags=["health"])
app.include_router(auth.router, prefix="/v1", tags=["auth"])
app.include_router(chat.router, prefix="/v1", tags=["chat"])
app.include_router(sessions.router, prefix="/v1", tags=["sessions"])
app.include_router(events.router, prefix="/v1", tags=["events"])
app.include_router(tasks.router, prefix="/v1", tags=["tasks"])
app.include_router(reminders.router, prefix="/v1", tags=["reminders"])
app.include_router(devices.router, prefix="/v1", tags=["devices"])
app.include_router(today.router, prefix="/v1", tags=["today"])
app.include_router(memory.router, prefix="/v1", tags=["memory"])
app.include_router(modes.router, prefix="/v1", tags=["modes"])
app.include_router(onboarding.router, prefix="/v1", tags=["onboarding"])
app.include_router(users.router, prefix="/v1", tags=["users"])
app.include_router(voice.router, prefix="/v1", tags=["voice"])
app.include_router(admin.router, prefix="/v1", tags=["admin"])
