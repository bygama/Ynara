"""Google Calendar de solo lectura (ADR-041): ``/v1/integrations/google-calendar``.

Cuatro rutas, todas con el ``user_id`` del JWT (``CurrentUser``):

- ``GET``: el estado ``{available, connected, status, last_synced_at, imported_count}``.
  Siempre 200 (con ``available: false`` si el backend no tiene el Client ID y el secreto).
- ``POST {code}``: conecta (limitado por usuario, igual que ``DELETE``). Canjea el código de
  Google, guarda el refresh token cifrado y sincroniza en el mismo pedido con un tope de
  10 s; si no llega, la conexión queda guardada y la sincronización sigue en Celery (la
  respuesta trae ``last_synced_at: null``).
- ``POST /sync``: sincroniza ahora (limitado por usuario). 409 si no hay conexión que sirva.
- ``DELETE``: revoca el token en Google (best-effort), borra la conexión y los eventos
  importados. 204; sirve también sin conexión y sin la integración prendida.

Errores con la forma ``{"detail": {"code", "message"}}`` (como las invitaciones y las
sesiones). ``POST`` y ``/sync`` responden 404 si la integración no está disponible. Regla #4:
ningún mensaje lleva texto de Google, el código recibido ni tokens.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1._http import too_many_requests
from app.core.config import get_settings
from app.core.deps import CurrentUser, DbSession, GoogleCalendarClientDep, TokenStoreDep
from app.core.ratelimit import (
    check_google_calendar_link_rate_limit,
    check_google_calendar_sync_rate_limit,
)
from app.core.token_store import TokenStore
from app.integrations.google_calendar import (
    GoogleCalendarClient,
    GoogleInvalidCodeError,
    GoogleRejectedError,
    GoogleUnavailableError,
)
from app.schemas.google_calendar import GoogleCalendarConnectRequest, GoogleCalendarStatusOut
from app.services.google_calendar import (
    CalendarScopeMissingError,
    GoogleCalendarNotConnectedError,
    GoogleCalendarService,
    NoRefreshTokenError,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# Tope de la primera sincronización dentro del pedido de conexión (ADR-041 D5).
INLINE_SYNC_TIMEOUT_S = 10.0


def _error(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _not_available() -> HTTPException:
    return _error(
        status.HTTP_404_NOT_FOUND,
        "google_calendar_unavailable",
        "La conexión con Google Calendar no está disponible.",
    )


def _require_client(client: GoogleCalendarClient | None) -> GoogleCalendarClient:
    """El cliente de Google, o 404 si la integración no está disponible."""
    if client is None or not get_settings().google_calendar_available:
        raise _not_available()
    return client


async def _recover_session(session: AsyncSession) -> None:
    """Deja la sesión usable tras cancelar un ``sync`` a medias (el tope de 10 s).

    Una cancelación en medio de una consulta puede dejar la conexión en un estado raro y que
    el ``rollback`` también falle. Si pasa, se cierra la sesión (suelta la conexión) y la
    siguiente consulta abre una transacción nueva: el estado ya commiteado no se pierde.
    """
    try:
        await session.rollback()
    except Exception as exc:
        logger.warning("google calendar session rollback failed: %s", type(exc).__name__)
        try:
            await session.close()
        except Exception as close_exc:
            logger.warning("google calendar session close failed: %s", type(close_exc).__name__)


async def _check_link_rate_limit(store: TokenStore, user_id: UUID) -> None:
    if not await check_google_calendar_link_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().google_calendar_link_window_seconds)


def _enqueue_sync(user_id: str) -> None:
    """Deja la sincronización en Celery. Best-effort: el beat la retoma a los 30 minutos."""
    # Import perezoso: el router no necesita el worker de Celery para levantar.
    from app.workflows.google_calendar_sync import sync_google_calendar

    try:
        sync_google_calendar.delay(user_id)
    except Exception as exc:  # el broker caído NO rompe la conexión ya guardada
        logger.warning("sync_google_calendar enqueue failed: %s", type(exc).__name__)


@router.get(
    "/integrations/google-calendar",
    response_model=GoogleCalendarStatusOut,
    status_code=status.HTTP_200_OK,
)
async def get_google_calendar_status(
    session: DbSession,
    user_id: CurrentUser,
) -> GoogleCalendarStatusOut:
    """Estado de la conexión. Solo lectura; no le habla a Google."""
    available = get_settings().google_calendar_available
    return await GoogleCalendarService(session, user_id, None).status(available=available)


@router.post(
    "/integrations/google-calendar",
    response_model=GoogleCalendarStatusOut,
    status_code=status.HTTP_200_OK,
)
async def connect_google_calendar(
    payload: GoogleCalendarConnectRequest,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    client: GoogleCalendarClientDep,
) -> GoogleCalendarStatusOut:
    """Conecta Google Calendar con el código del front y trae los eventos.

    - 404: integración no disponible. 400 ``invalid_code``: Google rechazó el código.
      400 ``no_refresh_token``: Google no devolvió refresh token (ya había autorizado; el
      front repite con ``prompt=consent``); no se guarda nada. 422 ``calendar_scope_missing``:
      falta el permiso de ver eventos; no se guarda nada. 502 ``google_unavailable``: Google no
      respondió o rechazó el pedido.
    - Con la conexión guardada (commit), sincroniza con un tope de 10 s. Si no termina, o falla
      por algo propio, deja la sincronización en Celery y responde igual con el estado.
    """
    google = _require_client(client)
    await _check_link_rate_limit(store, user_id)
    service = GoogleCalendarService(session, user_id, google)
    try:
        await service.connect(payload.code)
    except GoogleInvalidCodeError:
        raise _error(
            status.HTTP_400_BAD_REQUEST,
            "invalid_code",
            "Google no aceptó el código. Probá conectar de nuevo.",
        ) from None
    except NoRefreshTokenError:
        raise _error(
            status.HTTP_400_BAD_REQUEST,
            "no_refresh_token",
            "Google no entregó el permiso permanente. Probá conectar de nuevo.",
        ) from None
    except CalendarScopeMissingError:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "calendar_scope_missing",
            "Falta el permiso para ver tus eventos de Google Calendar.",
        ) from None
    except (GoogleUnavailableError, GoogleRejectedError):
        raise _error(
            status.HTTP_502_BAD_GATEWAY,
            "google_unavailable",
            "No pudimos hablar con Google. Probá de nuevo en un rato.",
        ) from None
    await session.commit()

    try:
        await asyncio.wait_for(service.sync(), timeout=INLINE_SYNC_TIMEOUT_S)
        await session.commit()
    except Exception as exc:  # incluye el TimeoutError del tope de 10 s
        await _recover_session(session)
        if not isinstance(exc, TimeoutError | GoogleCalendarNotConnectedError):
            logger.warning("google calendar inline sync failed: %s", type(exc).__name__)
        if not isinstance(exc, GoogleCalendarNotConnectedError):
            _enqueue_sync(str(user_id))

    return await service.status(available=True)


@router.post(
    "/integrations/google-calendar/sync",
    response_model=GoogleCalendarStatusOut,
    status_code=status.HTTP_200_OK,
)
async def sync_google_calendar_now(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    client: GoogleCalendarClientDep,
) -> GoogleCalendarStatusOut:
    """Sincroniza ahora. 404 sin la integración, 429 por el límite, 409 sin conexión que sirva.

    Un error de Google no es un error del pedido: queda en el estado de la conexión
    (``status``/``last_synced_at``) y la respuesta es el estado.
    """
    google = _require_client(client)
    settings = get_settings()
    if not await check_google_calendar_sync_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.google_calendar_sync_window_seconds)
    service = GoogleCalendarService(session, user_id, google)
    try:
        await service.sync(now=datetime.now(UTC))
    except GoogleCalendarNotConnectedError:
        raise _error(
            status.HTTP_409_CONFLICT,
            "google_calendar_not_connected",
            "Google Calendar no está conectado.",
        ) from None
    await session.commit()
    return await service.status(available=True)


@router.delete("/integrations/google-calendar", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_google_calendar(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    client: GoogleCalendarClientDep,
) -> Response:
    """Desconecta: revoca en Google (si se puede), borra la conexión y los eventos importados.

    429 por el límite compartido con ``POST`` (sin la integración prendida también aplica).
    """
    await _check_link_rate_limit(store, user_id)
    await GoogleCalendarService(session, user_id, client).disconnect()
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
