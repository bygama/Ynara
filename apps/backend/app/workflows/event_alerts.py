"""Aviso por Web Push antes de cada evento de la agenda (ADR-042).

Cada persona elige la anticipación (``notify_events_lead_min``: 10 minutos si no la tocó).
Cada minuto (beat) busca los ``calendar_events`` que empiezan en ``[now, now + anticipación
+ 1)`` minutos, sin cancelar y que no son de día completo, de personas con alguna
suscripción web con claves y con ``notify_events`` prendido. Lo normal es que el aviso salga
en la corrida de esa anticipación; la ventana arranca en ``now`` para que una corrida
perdida, o un evento creado con menos tiempo, igual avise en la corrida siguiente. El cuerpo
dice lo que falta de verdad («En 1 hora», «En 4 minutos», «En 1 minuto», «Ahora»).

Como un evento cae en varias corridas, el aviso se reclama antes de mandarlo con una marca
en Redis (``SET NX``) por evento y hora de inicio, sin columnas nuevas: si el evento se
mueve, la hora nueva vuelve a avisar. Si el envío falla (excepción, o solo errores
pasajeros del servicio de push), la marca se suelta y la corrida siguiente lo reintenta
mientras el evento no haya empezado.

Sin Redis no se manda (la marca falla cerrado): mejor un aviso de menos que uno repetido.
Cada repetición avisa. Los eventos repetidos de Ynara traen solo su primera fecha en
``start_at``, así que se expande ``recurrence`` en la ventana (``event_starts``); los
importados de Google llegan ya expandidos (``singleEvents``).

Ninguna cuenta puede atrasar a las demás: cada una entra con hasta ``MAX_ONCE_PER_USER``
eventos y ``MAX_SERIES`` series por corrida, y se atiende el primero de todas antes que el
segundo de ninguna.

Fallo aislado por evento y logs con ids y conteos (regla 4a): nunca el título ni los
endpoints.
"""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Label, case, exists, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.recurrence import MAX_SERIES, MAX_SERIES_COST, event_starts, series_cost
from app.core.timezones import tz_or_app
from app.core.token_store import TokenStore
from app.enums import DevicePlatform, EventStatus
from app.models.calendar_event import CalendarEvent
from app.models.device_token import DeviceToken
from app.models.user import User
from app.services.notifications import NotificationDelivery, PushMessage
from app.services.preferences import (
    EVENTS_LEAD_CHOICES,
    EVENTS_LEAD_DEFAULT,
    events_lead_minutes,
)
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session
from app.workflows._push import notifier_for, push_to_user, user_zone, worker_token_store

logger = logging.getLogger(__name__)

# Tope de eventos de una sola vez por corrida (los que están en la ventana de su dueño).
BATCH_SIZE = 500
# Y de una sola persona: los que siguen entran en las corridas siguientes, a medida que
# empiezan los primeros.
MAX_ONCE_PER_USER = 20
# La marca dura más que la ventana más larga: un evento no avisa dos veces.
_CLAIM_TTL_S = 2 * 60 * 60
# Pasado el inicio el aviso no sirve: el servicio de push lo guarda hasta entonces (con un
# piso de un minuto, para el «Ahora»).
_MIN_TTL_S = 60


def alert_window(lead_minutes: int) -> timedelta:
    """Hasta cuándo se mira: la anticipación más un minuto, el que separa dos corridas."""
    return timedelta(minutes=lead_minutes + 1)


def minutes_until(start_at: datetime, now: datetime) -> int:
    """Los minutos que faltan, redondeados (30 segundos o más suman uno)."""
    return max(0, int((start_at - now).total_seconds() + 30) // 60)


def lead_text(minutes: int) -> str:
    """«Ahora», «En 1 minuto», «En N minutos» o «En 1 hora» (la anticipación más larga)."""
    if minutes <= 0:
        return "Ahora"
    if minutes == 1:
        return "En 1 minuto"
    if minutes >= 60:
        return "En 1 hora"
    return f"En {minutes} minutos"


def event_message(
    event_id: UUID,
    title: str,
    start_local: datetime,
    *,
    now: datetime,
    location: str | None = None,
) -> PushMessage:
    """El aviso de un evento (contrato con la web): su título y cuánto falta, a su hoja.

    El cuerpo es «En 10 minutos · 16:00», con « · <lugar>» al final si el evento tiene uno.
    """
    seconds_left = int((start_local - now).total_seconds())
    parts = [lead_text(minutes_until(start_local, now)), f"{start_local:%H:%M}"]
    if location and location.strip():
        parts.append(location)
    return PushMessage(
        title=title,
        body=" · ".join(parts),
        url=f"/agenda?evento={event_id}",
        tag=f"event:{event_id}",
        ttl=max(_MIN_TTL_S, seconds_left),
        urgency="high",
    )


def claim_key(event_id: UUID, start_at: datetime) -> str:
    """La marca de "ya avisado" de un evento en su hora de inicio."""
    return f"push:event:{event_id}:{int(start_at.timestamp())}"


async def _run(
    db: AsyncSession,
    *,
    now: datetime,
    notifier: NotificationDelivery,
    store: TokenStore,
    commit: bool,
) -> int:
    has_web_push = (
        exists()
        .where(
            DeviceToken.user_id == CalendarEvent.user_id,
            DeviceToken.platform == DevicePlatform.WEB,
            DeviceToken.p256dh.is_not(None),
            DeviceToken.auth.is_not(None),
        )
        .correlate(CalendarEvent)
    )
    # El límite de cada dueño. Un valor raro guardado cae al de siempre, como en el lector.
    instant = CalendarEvent.start_at.type
    until = case(
        {str(lead): literal(now + alert_window(lead), instant) for lead in EVENTS_LEAD_CHOICES},
        value=User.preferences["notify_events_lead_min"].astext,
        else_=literal(now + alert_window(EVENTS_LEAD_DEFAULT), instant),
    )
    stmt = (
        select(
            CalendarEvent.id,
            CalendarEvent.user_id,
            CalendarEvent.title,
            CalendarEvent.start_at,
            CalendarEvent.recurrence,
            CalendarEvent.time_zone.label("event_zone"),
            CalendarEvent.location,
            User.time_zone,
            User.preferences,
        )
        .join(User, User.id == CalendarEvent.user_id)
        .where(
            CalendarEvent.start_at < until,
            CalendarEvent.status != EventStatus.CANCELLED,
            CalendarEvent.all_day.is_(False),
            User.preferences["notify_events"].astext.is_distinct_from("false"),
            has_web_push,
        )
    )
    repeats = func.cardinality(CalendarEvent.recurrence) > 0

    def place(first: ColumnElement[Any]) -> Label[int]:
        """El lugar de cada evento entre los de su dueño."""
        window = {"partition_by": CalendarEvent.user_id, "order_by": (first, CalendarEvent.id)}
        return func.row_number().over(**window).label("place")

    once = (
        stmt.add_columns(place(CalendarEvent.start_at.asc()))
        .where(repeats.is_not(True), CalendarEvent.start_at >= now)
        .subquery()
    )
    first_once = (
        select(once)
        .where(once.c.place <= MAX_ONCE_PER_USER)
        .order_by(once.c.place, once.c.start_at)
        .limit(BATCH_SIZE)
    )
    # Las series se miran sin tope entre todas: en SQL no se sabe cuál cae en la ventana.
    series = stmt.add_columns(place(CalendarEvent.start_at.desc())).where(repeats).subquery()
    some_series = select(series).where(series.c.place <= MAX_SERIES).order_by(series.c.place)
    sent = failed = 0
    due = []
    cost_per_user: Counter[UUID] = Counter()
    for row in [*(await db.execute(first_once)).all(), *(await db.execute(some_series)).all()]:
        if row.recurrence:
            cost_per_user[row.user_id] += series_cost(row.start_at, row.recurrence, now)
            if cost_per_user[row.user_id] > MAX_SERIES_COST:
                continue
        try:
            tz = tz_or_app(row.event_zone or row.time_zone)
            to_dt = now + alert_window(events_lead_minutes(row.preferences))
            starts = event_starts(row.start_at, row.recurrence, tz=tz, from_dt=now, to_dt=to_dt)
        except Exception as exc:
            failed += 1
            logger.error("dispatch_event_alerts: falló event_id=%s: %s", row.id, type(exc).__name__)
            continue
        due.extend((row, start_at) for start_at in starts)
    for row, start_at in due:
        event_id, user_id = row.id, row.user_id
        try:
            key = claim_key(event_id, start_at)
            if not await store.claim_flag(key, ttl_seconds=_CLAIM_TTL_S):
                continue
            message = event_message(
                event_id,
                row.title,
                start_at.astimezone(user_zone(row.time_zone)),
                now=now,
                location=row.location,
            )
            try:
                async with db.begin_nested():
                    report = await push_to_user(db, user_id, message, notifier)
            except Exception:
                await store.delete(key)  # la corrida siguiente lo reintenta
                raise
            if report.only_transient_failures:
                await store.delete(key)
            sent += report.sent
        except Exception as exc:
            failed += 1
            logger.error(
                "dispatch_event_alerts: falló event_id=%s: %s", event_id, type(exc).__name__
            )
        if commit:
            await db.commit()
    logger.info("dispatch_event_alerts: events=%d sent=%d failed=%d", len(due), sent, failed)
    return sent


async def _async_dispatch_event_alerts(
    *,
    session: AsyncSession | None = None,
    settings: Settings | None = None,
    now: datetime | None = None,
    notifier: NotificationDelivery | None = None,
    store: TokenStore | None = None,
) -> int:
    """Avisa los eventos que están por empezar. Devuelve cuántos avisos llegaron.

    Con ``session`` inyectada (tests) no commitea; ``store`` y ``notifier`` también se
    inyectan en los tests.
    """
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


@celery_app.task(bind=True, name="workflows.dispatch_event_alerts")
def dispatch_event_alerts(self) -> None:  # bind=True, self no se usa (sin retry)
    """Task Celery: avisos de eventos (cada minuto vía beat). Nunca tumba el worker."""
    try:
        sent = asyncio.run(_async_dispatch_event_alerts())
        logger.info("dispatch_event_alerts: sent=%d", sent)
    except Exception as exc:
        logger.error("dispatch_event_alerts: fallo: %s (sin datos de usuario)", type(exc).__name__)
