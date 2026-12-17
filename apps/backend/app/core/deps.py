"""Dependencias compartidas de FastAPI.

Sesión de DB async, usuario actual a partir de JWT, clientes LLM/embedder/
reranker leídos desde ``app.state`` (singletons construidos en el lifespan).
"""

from __future__ import annotations

import math
import time
from collections.abc import AsyncIterator
from functools import lru_cache
from typing import Annotated, Any
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.core.client_ip import parse_ip_networks, resolve_verified_client_ip
from app.core.config import get_settings
from app.core.google_id_token import GoogleIdTokenVerifier
from app.core.llm_protocol import (
    EmbeddingClientProtocol,
    LLMClientProtocol,
    RerankerProtocol,
    SpeechToTextProtocol,
    TextToSpeechProtocol,
)
from app.core.security import InvalidTokenError, token_epoch, verify_access_token
from app.core.token_store import TokenStore
from app.integrations.google_calendar import GoogleCalendarClient
from app.integrations.mercadopago import MercadoPagoClient
from app.models.user import User

# Detail ÚNICO del 401 de credenciales, compartido por ``get_current_claims`` /
# ``get_current_user`` (acá) y por ``auth.py`` (login/refresh/me). Vive en ``deps.py``
# (capa core, sin imports de ``app.api`` -> sin ciclo) y lo importa ``auth.py``. Mismo
# shape A PROPÓSITO: el 401 de un token malo y el 401 de credenciales de login deben ser
# indistinguibles (anti-enumeración, regla #4). detail estático: NUNCA se arma con
# ``str(exc)`` ni con el token/jti/sid crudo.
UNAUTHORIZED_DETAIL = "credenciales invalidas"


# Engine async (Postgres con asyncpg) construido LAZY: importar deps.py NO debe
# materializar un engine apuntando a ``settings.database_url`` (que en dev resuelve
# a PROD — jamás conectar sin override). ``get_engine()`` lo construye on-demand en
# el primer ``get_db()``/health-check, ya dentro del event loop, y lo cachea: un
# único engine/pool por proceso (mismo singleton que antes, sólo que diferido).
@lru_cache(maxsize=1)
def get_engine() -> AsyncEngine:
    """Construye (1 sola vez, cacheado) el engine async de la app.

    ``database_url`` puede venir en formato sync (``postgresql://...``); SQLAlchemy
    async necesita ``postgresql+asyncpg://``.

    Compatibilidad con los poolers de Supabase (pgbouncer): el transaction pooler
    (puerto 6543) no soporta prepared statements, que asyncpg cachea por default ->
    los desactivamos siempre (inocuo para el session pooler 5432 y la conexion
    directa). Con el transaction pooler ademas conviene NullPool: el pooling lo hace
    pgbouncer, SQLAlchemy no debe retener conexiones.

    Alta concurrencia (deuda D10): bajo transaction mode (6543) NullPool delega
    todo el pooling a pgbouncer, que multiplexea muchos clientes sobre pocas
    conexiones server-side; el limite efectivo de concurrencia lo fija pgbouncer
    (``default_pool_size``/``max_client_conn``), no la app, por eso NO se pasa
    ``pool_size`` (NullPool lo ignoraria). En session pooler 5432 / conexion
    directa si aplica ``pool_size=settings.database_pool_size`` (QueuePool propio).
    ``pool_pre_ping=True`` se mantiene en ambos: con NullPool+pgbouncer cada
    checkout es una conexion nueva contra el pooler local, asi que el SELECT 1 es
    de bajo costo y evita servir conexiones muertas tras un restart de
    pgbouncer/Supabase. El branching esta cubierto por
    ``tests/core/test_deps_engine.py`` (regresion del switch de pooler).
    """
    settings = get_settings()
    url = settings.database_url
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+asyncpg://", 1)
    engine_kwargs: dict[str, Any] = {
        "pool_pre_ping": True,
        "echo": False,
        "connect_args": {"statement_cache_size": 0},
    }
    if urlsplit(url).port == 6543:
        engine_kwargs["poolclass"] = NullPool
    else:
        engine_kwargs["pool_size"] = settings.database_pool_size
    return create_async_engine(url, **engine_kwargs)


@lru_cache(maxsize=1)
def get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    """Sessionmaker async (cacheado) atado al engine lazy de ``get_engine()``."""
    return async_sessionmaker(get_engine(), expire_on_commit=False, class_=AsyncSession)


async def get_db() -> AsyncIterator[AsyncSession]:
    """Yield de AsyncSession para inyección en endpoints."""
    async with get_sessionmaker()() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


DbSession = Annotated[AsyncSession, Depends(get_db)]


_oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/v1/auth/token", auto_error=True)


def get_token_store(request: Request) -> TokenStore:
    """Devuelve el ``TokenStore`` singleton construido en el lifespan (app.state).

    Mismo patrón que ``get_llm_client``/``get_embedder``: no es async (sólo lee el
    singleton); los métodos del store SÍ son async. En prod es un
    ``RedisTokenStore`` sobre ``app.state.redis``; en tests se overridea con un
    ``InMemoryTokenStore`` vía ``app.dependency_overrides``.
    """
    return request.app.state.token_store  # type: ignore[no-any-return]


TokenStoreDep = Annotated[TokenStore, Depends(get_token_store)]


def get_google_verifier(request: Request) -> GoogleIdTokenVerifier | None:
    """El verificador del ID token de Google del lifespan; ``None`` si no hay Client ID.

    ``None`` = el ingreso con Google está apagado (ADR-032 D1). ``getattr`` con default
    para las apps de tests que no corren el lifespan.
    """
    return getattr(request.app.state, "google_verifier", None)


GoogleVerifierDep = Annotated[GoogleIdTokenVerifier | None, Depends(get_google_verifier)]


def get_google_calendar_client(request: Request) -> GoogleCalendarClient | None:
    """El cliente de Google Calendar del lifespan; ``None`` si falta el Client ID o el secreto.

    ``None`` = la integración de calendario está apagada (ADR-041). ``getattr`` con default
    para las apps de tests que no corren el lifespan.
    """
    return getattr(request.app.state, "google_calendar_client", None)


GoogleCalendarClientDep = Annotated[
    GoogleCalendarClient | None, Depends(get_google_calendar_client)
]


def get_mercadopago_client(request: Request) -> MercadoPagoClient | None:
    """El cliente de Mercado Pago del lifespan; ``None`` sin credenciales (ADR-043).

    ``getattr`` con default para las apps de tests que no corren el lifespan.
    """
    return getattr(request.app.state, "mercadopago_client", None)


MercadoPagoClientDep = Annotated[MercadoPagoClient | None, Depends(get_mercadopago_client)]


async def get_current_claims(
    token: Annotated[str, Depends(_oauth2_scheme)],
    store: Annotated[TokenStore, Depends(get_token_store)],
) -> dict[str, Any]:
    """Valida el access JWT y devuelve el payload completo (no solo el ``sub``).

    Es la base de ``get_current_user`` (que extrae el ``UUID``). Levanta HTTP 401
    si el token es inválido/expirado/``type`` incorrecto, o si su ``jti`` está
    blocklisteado (logout/rotación). El header ``WWW-Authenticate: Bearer`` se
    incluye según el RFC 6750.

    Chequeo de blocklist + familia + usuario (issue #63 + item 1 de #142 + borrado de
    cuenta): un solo round-trip a Redis (``session_status`` -> ``MGET`` de la key de
    blocklist del ``jti``, la de revocación de familia del ``sid`` y la de revocación
    del usuario del ``sub``). Si el access fue revocado individualmente (``jti``
    blocklisteado por logout/rotación), O su familia entera fue revocada (``sid``
    matado por logout-de-sesión o reuse-detection del refresh), O su usuario fue
    revocado (``sub`` marcado por ``DELETE /v1/users/me``: mata TODAS las sesiones de
    la cuenta borrada, en cualquier dispositivo), -> 401. Revocar la familia mata TANTO
    el refresh COMO todos los access hermanos de esa sesión, cerrando el hueco de
    "revoqué el refresh pero el access robado vive 7 días".

    Época de sesión (ADR-032 D5): el mismo ``MGET`` (``session_status``) trae la copia de
    ``users.session_epoch``. Un access con ``sep`` menor que esa copia es de una sesión que
    se cortó (cuenta unida con Google o contraseña restablecida) -> 401. Sin copia (nunca se
    cortó, o venció) no se compara; la base no se lee acá.

    Compat: si el token NO tiene ``jti`` (pre-#63) o NO tiene ``sid`` (pre-item 1),
    ese componente del chequeo se saltea (``session_status`` recibe ``None`` y devuelve
    ``False`` para ese slot). fail-OPEN: si Redis cae, ``session_status`` devuelve nada
    revocado y sin época, y el token se acepta hasta su ``exp`` natural, nunca una caída
    total de auth.

    Regla #4: el ``detail`` es estático (``UNAUTHORIZED_DETAIL``); NUNCA se
    construye con ``str(exc)`` ni con el token/jti/sid/sub crudo.
    """
    _unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = verify_access_token(token)
    except InvalidTokenError as exc:
        raise _unauthorized from exc
    jti = payload.get("jti")
    sid = payload.get("sid")
    sub = payload.get("sub")
    status_ = await store.session_status(jti, sid, str(sub) if sub is not None else None)
    if status_.jti_revoked or status_.family_revoked or status_.user_revoked:
        # Token revocado (logout/rotación), familia revocada (logout-de-sesión /
        # reuse-detection) o usuario revocado (cuenta borrada): 401 uniforme, igual
        # que un token malo.
        raise _unauthorized
    if status_.user_epoch is not None and token_epoch(payload) < status_.user_epoch:
        # Sesión cortada (ADR-032 D5): el access es de una época anterior.
        raise _unauthorized
    return payload


CurrentClaims = Annotated[dict[str, Any], Depends(get_current_claims)]


async def get_current_user(
    claims: Annotated[dict[str, Any], Depends(get_current_claims)],
) -> UUID:
    """Extrae el user_id UUID del JWT validado (incl. chequeo de blocklist).

    Consume ``get_current_claims`` (firma/exp/type/blocklist) y devuelve el
    ``UUID`` del ``sub``. Levanta HTTP 401 si el ``sub`` falta o no es un UUID.
    Los consumidores vía ``CurrentUser`` siguen recibiendo un ``UUID`` sin
    cambios; el hit a Redis es transparente.
    """
    try:
        return UUID(claims["sub"])
    except (KeyError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=UNAUTHORIZED_DETAIL,
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


CurrentUser = Annotated[UUID, Depends(get_current_user)]


def _admin_ip_allowed(request: Request, *, allowed_cidrs: list[str]) -> bool:
    """Verifica si la IP real del cliente pertenece a ``allowed_cidrs`` (fail-closed)."""
    if not allowed_cidrs:
        return True
    peer = request.client.host if request.client else ""
    settings = get_settings()
    trusted = parse_ip_networks(tuple(settings.trusted_proxy_ips))
    addr = resolve_verified_client_ip(
        peer,
        request.headers.get(settings.real_ip_header),
        trusted_networks=trusted,
    )
    if addr is None:
        return False
    allowed = parse_ip_networks(tuple(allowed_cidrs))
    return any(addr in net for net in allowed)


async def get_current_admin(
    claims: CurrentClaims,
    user_id: Annotated[UUID, Depends(get_current_user)],
    session: DbSession,
    request: Request,
) -> UUID:
    """Gate de admin del panel interno (/v1/admin/*). Devuelve el ``user_id`` admin.

    Valida identidad admin (``user.is_admin`` o ``admin_bootstrap_ids``), vigencia
    acotada de sesión admin (``admin_session_max_minutes`` sobre ``iat``) y, si está
    configurada, la allowlist ``admin_allowed_ips``. Cualquier rechazo devuelve el mismo
    401 estático (``UNAUTHORIZED_DETAIL``) sin oráculo (regla #4).
    """
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )
    settings = get_settings()
    iat = claims.get("iat")
    if (
        isinstance(iat, bool)
        or not isinstance(iat, (int, float))
        or not math.isfinite(iat)
        or (time.time() - float(iat)) > (settings.admin_session_max_minutes * 60)
    ):
        raise unauthorized
    if not _admin_ip_allowed(request, allowed_cidrs=settings.admin_allowed_ips):
        raise unauthorized
    user = await session.get(User, user_id)
    is_admin = user is not None and (user.is_admin or str(user_id) in settings.admin_bootstrap_ids)
    if not is_admin:
        raise unauthorized
    return user_id


CurrentAdmin = Annotated[UUID, Depends(get_current_admin)]


# ---------------------------------------------------------------------------
# Clientes LLM / embedder / reranker — singletons del lifespan (app.state)
# ---------------------------------------------------------------------------
# El lifespan de app/main.py construye los singletons una vez en startup.
# Pasar del Fake a los proveedores de IA solo cambia el lifespan; estas deps no.


def get_llm_client(request: Request) -> LLMClientProtocol:
    """Devuelve el cliente LLM singleton construido en el lifespan.

    El type hint es ``LLMClientProtocol`` (``core/llm_protocol.py``), no
    ``app.llm.clients.base.LLMClient``: ``core`` no debe depender del
    feature-package ``app/llm/`` (ADR-011). El singleton concreto satisface el
    protocolo estructuralmente.
    """
    return request.app.state.llm_client  # type: ignore[no-any-return]


def get_embedder(request: Request) -> EmbeddingClientProtocol:
    """Devuelve el cliente de embeddings singleton construido en el lifespan.

    Tipado contra ``EmbeddingClientProtocol`` (``core``), no ``app.llm`` (ADR-011).
    """
    return request.app.state.embedder  # type: ignore[no-any-return]


def get_reranker(request: Request) -> RerankerProtocol:
    """Devuelve el cliente de reranking singleton construido en el lifespan.

    Tipado contra ``RerankerProtocol`` (``core``), no ``app.llm`` (ADR-011).
    """
    return request.app.state.reranker  # type: ignore[no-any-return]


def get_speech_to_text(request: Request) -> SpeechToTextProtocol | None:
    """Devuelve el STT singleton del lifespan, o ``None`` si la voz está en ``off``.

    ``None`` también si el lifespan no lo construyó (p.ej. bajo ``ASGITransport`` sin
    override): el endpoint lo trata como voz apagada (503), nunca como un 500.
    Tipado contra ``SpeechToTextProtocol`` (``core``), no ``app.llm`` (ADR-011).
    """
    return getattr(request.app.state, "speech_to_text", None)


def get_text_to_speech(request: Request) -> TextToSpeechProtocol | None:
    """Devuelve el TTS singleton del lifespan, o ``None`` si la voz está en ``off``.

    Mismo criterio que ``get_speech_to_text``.
    """
    return getattr(request.app.state, "text_to_speech", None)
