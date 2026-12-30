"""Resumen de la mañana por Web Push: «Tu día» (ADR-042).

Cada 5 minutos (beat) recorre a las personas con alguna suscripción web con claves y
``notify_daily`` prendido. A quien en su hora local ya pasó la que eligió
(``notify_daily_time``: 08:30 si no la tocó), y no hace más de una hora y media, le manda una
vez por día cuántos eventos y recordatorios tiene hoy y la primera sugerencia de
``build_suggestions``. Ese tope evita que una suscripción nueva a la tarde, o un deploy a la
noche, mande «Tu día» fuera de hora.

Si la persona no tiene ningún evento ni recordatorio hoy, no se manda: la sugerencia sola
casi siempre existe (los nudges de arranque por modo) y sería un aviso diario sin nada
nuevo. Es determinístico, sin LLM.

"Una vez por día" es una marca en Redis (``SET NX``) con la fecha local,
``push:daily:<user>:<fecha>``. Sin Redis no se manda (falla cerrado). Si después de tomar
la marca falla ``build_suggestions`` o el envío (excepción, o solo errores pasajeros del
servicio de push), la marca se suelta y la corrida siguiente lo reintenta dentro de la
ventana. Fallo aislado por persona y logs con ids y conteos (regla 4a).

Quien cambia la hora ese mismo día puede quedarse sin el de hoy: si la nueva ya pasó hace más
de una hora y media, o el de la hora anterior ya salió, el próximo es el de mañana.

Un evento repetido cuenta cada día que cae (``events_starts``).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, time, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.recurrence import MAX_SERIES, events_starts
from app.core.token_store import TokenStore
from app.enums import DevicePlatform, EventStatus, ReminderStatus
from app.models.calendar_event import CalendarEvent
from app.models.device_token import DeviceToken
from app.models.reminder import Reminder
from app.models.user import User
from app.services.notifications import NotificationDelivery, PushMessage
from app.services.preferences import daily_brief_time, notify_enabled
from app.services.today import build_suggestions
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session
from app.workflows._push import notifier_for, push_to_user, user_zone, worker_token_store

logger = logging.getLogger(__name__)

_SEND_WINDOW = timedelta(minutes=90)
_CLAIM_TTL_S = 36 * 60 * 60
# El servicio de push lo guarda para un dispositivo apagado solo mientras dure la ventana.
_MIN_TTL_S = 60


def in_send_window(local: datetime, send_from: time) -> bool:
    """¿Ya es la hora elegida, y no pasó hace más de ``_SEND_WINDOW``? (En hora de reloj.)"""
    wall = local.replace(tzinfo=None)
    start = datetime.combine(wall.date(), send_from)
    return start <= wall < start + _SEND_WINDOW


def _seconds_left(local: datetime, send_from: time) -> int:
    """Lo que falta para que cierre la ventana de hoy, con un piso de un minuto."""
    wall = local.replace(tzinfo=None)
    end = datetime.combine(wall.date(), send_from) + _SEND_WINDOW
    return max(_MIN_TTL_S, int((end - wall).total_seconds()))


def _plural(count: int, singular: str, plural: str) -> str:
    return f"{count} {singular if count == 1 else plural}"


def daily_body(events: int, reminders: int, suggestion: str | None) -> str:
    """«2 eventos y 1 recordatorio. Ynara sugiere: …» (``PushMessage`` lo recorta a 160)."""
    parts = []
    if events:
        parts.append(_plural(events, "evento", "eventos"))
    if reminders:
        parts.append(_plural(reminders, "recordatorio", "recordatorios"))
    body = " y ".join(parts) + "."
    if suggestion:
        body += f" Ynara sugiere: {suggestion[:1].lower()}{suggestion[1:]}"
    return body


def daily_message(local_date: str, body: str, *, ttl: int) -> PushMessage:
    """El aviso del resumen (contrato con la web): «Tu día», a ``/hoy``."""
    return PushMessage(
        title="Tu día",
        body=body,
        url="/hoy",
        tag=f"daily:{local_date}",
        ttl=ttl,
    )


async def _counts(
    db: AsyncSession, user_id: UUID, day_start: datetime, day_end: datetime, *, tz: str
) -> tuple[int, int]:
    rows = await db.execute(
        select(CalendarEvent.start_at, CalendarEvent.recurrence, CalendarEvent.time_zone)
        .where(
            CalendarEvent.user_id == user_id,
            or_(
                CalendarEvent.start_at >= day_start,
                func.cardinality(CalendarEvent.recurrence) > 0,
            ),
            CalendarEvent.start_at < day_end,
            CalendarEvent.status != EventStatus.CANCELLED,
        )
        .order_by(CalendarEvent.start_at.desc(), CalendarEvent.id)
        .limit(MAX_SERIES)
    )
    events = sum(map(len, events_starts(rows, tz=tz, from_dt=day_start, to_dt=day_end)))
    reminders = await db.scalar(
        select(func.count())
        .select_from(Reminder)
        .where(
            Reminder.user_id == user_id,
            Reminder.remind_at >= day_start,
            Reminder.remind_at < day_end,
            Reminder.status.in_((ReminderStatus.PENDING, ReminderStatus.SENT)),
        )
    )
    return events, int(reminders or 0)


async def _brief_one(
    db: AsyncSession,
    user_id: UUID,
    time_zone: str | None,
    preferences: dict[str, Any] | None,
    *,
    now: datetime,
    notifier: NotificationDelivery,
    store: TokenStore,
) -> int:
    zone = user_zone(time_zone)
    local = now.astimezone(zone)
    if not notify_enabled(preferences, "daily"):
        return 0
    send_from = daily_brief_time(preferences)
    if not in_send_window(local, send_from):
        return 0
    key = f"push:daily:{user_id}:{local.date().isoformat()}"
    if await store.has_flag(key):
        return 0
    day_start = datetime.combine(local.date(), time(0, 0), tzinfo=zone)
    day_end = datetime.combine(local.date() + timedelta(days=1), time(0, 0), tzinfo=zone)
    events, reminders = await _counts(db, user_id, day_start, day_end, tz=zone.key)
    if events + reminders == 0:
        return 0
    if not await store.claim_flag(key, ttl_seconds=_CLAIM_TTL_S):
        return 0
    try:
        suggestions = await build_suggestions(db, user_id, now=now, tz=zone.key)
        body = daily_body(events, reminders, suggestions[0].title if suggestions else None)
        message = daily_message(local.date().isoformat(), body, ttl=_seconds_left(local, send_from))
        report = await push_to_user(db, user_id, message, notifier)
    except Exception:
        await store.delete(key)  # la corrida siguiente lo reintenta
        raise
    if report.only_transient_failures:
        await store.delete(key)
    return report.sent


async def _run(
    db: AsyncSession,
    *,
    now: datetime,
    notifier: NotificationDelivery,
    store: TokenStore,
    commit: bool,
) -> int:
    has_web_push = exists().where(
        DeviceToken.user_id == User.id,
        DeviceToken.platform == DevicePlatform.WEB,
        DeviceToken.p256dh.is_not(None),
        DeviceToken.auth.is_not(None),
    )
    rows = (
        await db.execute(
            select(User.id, User.time_zone, User.preferences).where(has_web_push).order_by(User.id)
        )
    ).all()
    sent = failed = 0
    for user_id, time_zone, preferences in rows:
        try:
            async with db.begin_nested():
                sent += await _brief_one(
                    db, user_id, time_zone, preferences, now=now, notifier=notifier, store=store
                )
        except Exception as exc:
            failed += 1
            logger.error("dispatch_daily_brief: falló user_id=%s: %s", user_id, type(exc).__name__)
        if commit:
            await db.commit()
    logger.info("dispatch_daily_brief: users=%d sent=%d failed=%d", len(rows), sent, failed)
    return sent


async def _async_dispatch_daily_brief(
    *,
    session: AsyncSession | None = None,
    settings: Settings | None = None,
    now: datetime | None = None,
    notifier: NotificationDelivery | None = None,
    store: TokenStore | None = None,
) -> int:
    """Manda los resúmenes de la mañana que tocan. Devuelve a cuántas suscripciones llegaron."""
    current = now or datetime.now(UTC)
    cfg = settings or get_settings()
    async with notifier_for(cfg, notifier) as notify:
        if store is None:
            async with worker_token_store(cfg) as redis_store:
                return await _with_session(cfg, session, current, notify, redis_store)
        return await _with_session(cfg, session, current, notify, store)


async def _with_session(
    cfg: Settings,
    session: AsyncSession | None,
    now: datetime,
    notifier: NotificationDelivery,
    store: TokenStore,
) -> int:
    if session is not None:
        return await _run(session, now=now, notifier=notifier, store=store, commit=False)
    async with worker_session(cfg) as db:
        return await _run(db, now=now, notifier=notifier, store=store, commit=True)


@celery_app.task(bind=True, name="workflows.dispatch_daily_brief")
def dispatch_daily_brief(self) -> None:  # bind=True, self no se usa (sin retry)
    """Task Celery: el resumen de la mañana (cada 5 minutos vía beat). Nunca tumba el worker."""
    try:
        sent = asyncio.run(_async_dispatch_daily_brief())
        logger.info("dispatch_daily_brief: sent=%d", sent)
    except Exception as exc:
        logger.error("dispatch_daily_brief: fallo: %s (sin datos de usuario)", type(exc).__name__)
