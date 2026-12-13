"""Sincronización de Google Calendar en Celery (ADR-041 D5).

Dos tasks:

- ``workflows.sync_google_calendar``: sincroniza a UN usuario. La encola el alta cuando la
  primera sincronización no entró en los 10 s del pedido, y el fan-out del beat.
- ``workflows.sync_google_calendars``: la tarea del beat (cada 30 minutos). Recorre las
  conexiones ``connected`` y ``error`` y encola una task por usuario, con un escalonado de
  hasta unos minutos para no pegarle a Google todas juntas.

Política de fiabilidad: at-most-once, como el resto de las tasks operativas (default de
``celery_app``). Es seguro: el beat reintenta a los 30 minutos y la sincronización es
idempotente (upsert por ``(user_id, external_id)``). Fail-open: un fallo no tumba el worker y
se loguea solo el tipo del error y ids opacos (regla #4), nunca eventos ni tokens.
"""

from __future__ import annotations

import asyncio
import logging
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.enums import GoogleCalendarLinkStatus
from app.integrations.google_calendar import REQUEST_TIMEOUT, GoogleCalendarClient
from app.models.google_calendar_link import GoogleCalendarLink
from app.services.google_calendar import GoogleCalendarNotConnectedError, GoogleCalendarService
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session

logger = logging.getLogger(__name__)

__all__ = ["sync_google_calendar", "sync_google_calendars"]

# Ventana en segundos sobre la que el fan-out escalona las tasks por usuario.
_FANOUT_SPREAD_SECONDS = 300


async def _async_sync_user(
    user_id: UUID,
    *,
    session: AsyncSession | None = None,
    client: GoogleCalendarClient | None = None,
    settings: Settings | None = None,
) -> bool:
    """Sincroniza a un usuario. ``True`` si terminó sin error de Google.

    Con ``session`` / ``client`` inyectados (tests) los usa y NO commitea ni cierra nada; sin
    ellos arma el engine ``NullPool`` y un ``httpx.AsyncClient`` propio, y commitea al salir.
    """
    cfg = settings or get_settings()
    if not cfg.google_calendar_available:
        return False

    if session is not None and client is not None:
        return await _sync_with(session, user_id, client)

    http = httpx.AsyncClient(timeout=REQUEST_TIMEOUT)
    try:
        real_client = GoogleCalendarClient(
            http,
            client_id=cfg.google_client_id,
            client_secret=cfg.google_client_secret.get_secret_value(),
        )
        async with worker_session(cfg) as db_session:
            return await _sync_with(db_session, user_id, real_client)
    finally:
        await http.aclose()


async def _sync_with(session: AsyncSession, user_id: UUID, client: GoogleCalendarClient) -> bool:
    try:
        outcome = await GoogleCalendarService(session, user_id, client).sync()
    except GoogleCalendarNotConnectedError:
        return False
    return outcome.ok


@celery_app.task(bind=True, name="workflows.sync_google_calendar")
def sync_google_calendar(self, user_id: str) -> None:  # bind=True, self no se usa (sin retry)
    """Task Celery: sincroniza el Google Calendar de un usuario (best-effort)."""
    try:
        ok = asyncio.run(_async_sync_user(UUID(user_id)))
        logger.info("sync_google_calendar: user=%s ok=%s", user_id, ok)
    except Exception as exc:
        # logger.error (NO logger.exception): el traceback podría arrastrar contenido.
        logger.error("sync_google_calendar: fallo (user=%s): %s", user_id, type(exc).__name__)


async def _connected_user_ids(
    session: AsyncSession | None = None, settings: Settings | None = None
) -> list[UUID]:
    # ``error`` también se reintenta (es un rechazo de Google que puede haberse arreglado:
    # API recién habilitada, cuota); ``revoked`` no, hay que reconectar.
    stmt = select(GoogleCalendarLink.user_id).where(
        GoogleCalendarLink.status.in_(
            (GoogleCalendarLinkStatus.CONNECTED, GoogleCalendarLinkStatus.ERROR)
        )
    )
    if session is not None:
        return list((await session.execute(stmt)).scalars().all())
    async with worker_session(settings or get_settings()) as db_session:
        return list((await db_session.execute(stmt)).scalars().all())


@celery_app.task(bind=True, name="workflows.sync_google_calendars")
def sync_google_calendars(self) -> None:  # bind=True, self no se usa (sin retry)
    """Task del beat (cada 30 min): encola la sincronización de cada conexión que sirve."""
    try:
        if not get_settings().google_calendar_available:
            return
        user_ids = asyncio.run(_connected_user_ids())
        for index, user_id in enumerate(user_ids):
            sync_google_calendar.apply_async(
                args=[str(user_id)], countdown=index % _FANOUT_SPREAD_SECONDS
            )
        logger.info("sync_google_calendars: encoladas=%d", len(user_ids))
    except Exception as exc:
        logger.error("sync_google_calendars: fallo al encolar: %s", type(exc).__name__)
