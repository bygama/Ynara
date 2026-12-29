"""Entrypoint de FastAPI.

Levanta la app, registra middlewares y monta routers de la API v1.
"""

from __future__ import annotations

from contextlib import asynccontextmanager

import httpx
import redis.asyncio as aioredis
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.api.v1 import (
    admin,
    auth,
    billing,
    chat,
    devices,
    events,
    google_calendar,
    health,
    memory,
    modes,
    onboarding,
    push,
    reminders,
    sessions,
    tasks,
    today,
    users,
    voice,
)
from app.api.v1._chat_stream import CHAT_SESSION_HEADER
from app.core.config import get_settings
from app.core.db_guard import guard_against_prod_db_in_dev
from app.core.deps import get_engine
from app.core.google_id_token import KEYS_FETCH_TIMEOUT_S, GoogleIdTokenVerifier
from app.core.logging_setup import configure_logging
from app.core.observability import init_sentry
from app.core.request_id import REQUEST_ID_HEADER, RequestIdMiddleware
from app.core.token_store import RedisTokenStore
from app.core.validation_errors import validation_exception_handler
from app.integrations.google_calendar import REQUEST_TIMEOUT as GOOGLE_CALENDAR_TIMEOUT
from app.integrations.google_calendar import GoogleCalendarClient
from app.integrations.mercadopago import REQUEST_TIMEOUT as MERCADOPAGO_TIMEOUT
from app.integrations.mercadopago import MercadoPagoClient
from app.llm.clients.factory import build_llm_clients, build_voice_clients
from app.llm.clients.provider_calls import RedisProviderCallRecorder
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

    # Redis singleton + token store (blocklist + rate-limit, issue #63). UN solo
    # cliente para toda la app: lo reusan las deps de auth, health.check_redis y el
    # registro del último resultado de cada proveedor de IA (panel admin).
    app.state.redis = aioredis.from_url(settings.redis_url)
    app.state.token_store = RedisTokenStore(app.state.redis)

    # startup — clientes como singletons. La factory gatea Fakes (dev/test) vs. el
    # ResilientClient sobre los proveedores de IA (api); el resto del stack no cambia.
    cfg = load_llm_config()
    (
        app.state.llm_client,
        app.state.embedder,
        app.state.reranker,
    ) = build_llm_clients(settings, cfg, recorder=RedisProviderCallRecorder(app.state.redis))
    # Voz (ADR-029): STT y TTS por separado, ``None`` si su backend es ``off``. Con un
    # proveedor real comparten un httpx.AsyncClient, que se cierra en el shutdown.
    app.state.voice = build_voice_clients(settings)
    app.state.speech_to_text = app.state.voice.speech_to_text
    app.state.text_to_speech = app.state.voice.text_to_speech

    # Ingreso con Google (ADR-032 D1): solo con ``GOOGLE_CLIENT_ID``; sin él queda en
    # ``None`` y ``/v1/auth/google`` responde 404. Su httpx.AsyncClient baja las claves
    # públicas de Google y se cierra en el shutdown.
    app.state.google_verifier = (
        GoogleIdTokenVerifier(
            settings.google_client_id, httpx.AsyncClient(timeout=KEYS_FETCH_TIMEOUT_S)
        )
        if settings.google_client_id
        else None
    )

    # Google Calendar de solo lectura (ADR-041): solo con ``GOOGLE_CLIENT_ID`` y
    # ``GOOGLE_CLIENT_SECRET``; sin ellos queda en ``None`` y los endpoints responden 404.
    app.state.google_calendar_client = (
        GoogleCalendarClient(
            httpx.AsyncClient(timeout=GOOGLE_CALENDAR_TIMEOUT),
            client_id=settings.google_client_id,
            client_secret=settings.google_client_secret.get_secret_value(),
        )
        if settings.google_calendar_available
        else None
    )

    # Cobro con Mercado Pago (ADR-043): con credenciales, aunque ``BILLING_ENABLED`` esté
    # apagado (la baja, ``/sync``, el webhook y el borrado de la cuenta siguen andando para
    # las suscripciones vivas). Sin credenciales queda en ``None`` y todo responde 404. Sin
    # redirecciones: una respuesta 3xx de la API es inesperada.
    app.state.mercadopago_client = (
        MercadoPagoClient(
            httpx.AsyncClient(timeout=MERCADOPAGO_TIMEOUT, follow_redirects=False),
            access_token=settings.mp_access_token.get_secret_value(),
            base_url=settings.mp_api_base_url,
        )
        if settings.billing_provider_configured
        else None
    )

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
    if app.state.google_verifier is not None:
        await app.state.google_verifier.aclose()
    if app.state.google_calendar_client is not None:
        await app.state.google_calendar_client.aclose()
    if app.state.mercadopago_client is not None:
        await app.state.mercadopago_client.aclose()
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
    # X-Chat-Session-Id: la sesión donde queda un turno del stream, que la web necesita
    # si la persona lo detiene antes del ``done`` (#634).
    allow_headers=["Authorization", "Content-Type", REQUEST_ID_HEADER],
    expose_headers=[REQUEST_ID_HEADER, "Retry-After", CHAT_SESSION_HEADER],
    # El navegador guarda el preflight 2 h (el default de Starlette son 600 s): sin esto,
    # cada 10 min el primer pedido con Authorization pagaba un OPTIONS extra. Chrome
    # topea en 7200 s.
    max_age=7200,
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

# 422 de validación sin ``input`` (regla #4): ver ``app/core/validation_errors.py``.
app.add_exception_handler(RequestValidationError, validation_exception_handler)


app.include_router(health.router, prefix="/v1", tags=["health"])
app.include_router(auth.router, prefix="/v1", tags=["auth"])
app.include_router(chat.router, prefix="/v1", tags=["chat"])
app.include_router(sessions.router, prefix="/v1", tags=["sessions"])
app.include_router(events.router, prefix="/v1", tags=["events"])
app.include_router(tasks.router, prefix="/v1", tags=["tasks"])
app.include_router(reminders.router, prefix="/v1", tags=["reminders"])
app.include_router(devices.router, prefix="/v1", tags=["devices"])
app.include_router(push.router, prefix="/v1", tags=["push"])
app.include_router(today.router, prefix="/v1", tags=["today"])
app.include_router(memory.router, prefix="/v1", tags=["memory"])
app.include_router(modes.router, prefix="/v1", tags=["modes"])
app.include_router(onboarding.router, prefix="/v1", tags=["onboarding"])
app.include_router(users.router, prefix="/v1", tags=["users"])
app.include_router(voice.router, prefix="/v1", tags=["voice"])
app.include_router(google_calendar.router, prefix="/v1", tags=["integrations"])
app.include_router(billing.router, prefix="/v1", tags=["billing"])
app.include_router(admin.router, prefix="/v1", tags=["admin"])
