"""Despacho de los recordatorios vencidos, con su aviso por Web Push (ADR-042).

Scan GLOBAL por tiempo (cada minuto vía beat): toma los ``pending`` cuya hora llegó
(``remind_at <= now``), le manda el aviso a la persona y los pasa a ``sent``.

``sent`` quiere decir **vencido y despachado**, no «llegó a un dispositivo»: se marca
igual si la persona apagó los avisos de recordatorios, si no tiene ninguna suscripción,
si el aviso falló o si el recordatorio venció hace más de ``MAX_AGE`` (un worker caído
no despierta a nadie con avisos viejos al volver). La única excepción es un envío en el
que todas las suscripciones dieron un error pasajero (429, 5xx o la red): el
recordatorio queda ``pending`` y se reintenta el minuto siguiente, hasta ``MAX_AGE``.

Reglas:

1. Una sola pasada por corrida, de hasta ``DISPATCH_BATCH_SIZE``: lo que quede, o lo que
   se reintenta, va en la corrida siguiente (así una fila que falla no se vuelve a elegir
   en un loop dentro de la misma corrida).
2. Cada recordatorio se toma con ``SELECT ... FOR UPDATE SKIP LOCKED`` de a uno y se
   commitea apenas se despacha: dos corridas superpuestas no mandan el mismo aviso, y
   el commit de uno no suelta el lock de los demás del lote.
3. Fallo aislado: cada recordatorio corre en su savepoint; si uno falla se loguea su id y
   el tipo de la excepción, y sigue el próximo.
4. Uno que se repite (``recurrence``) no queda ``sent``: la fecha despachada pasa a una fila
   propia, que es la del aviso y sus botones, y la serie sigue ``pending`` en la próxima
   fecha que todavía no pasó (un worker caído tres días no manda tres avisos).
5. Regla 4a: se loguean ids opacos y conteos. Nunca el texto, los endpoints ni el
   token de acción.

El aviso lleva el texto como título, «Recordatorio · HH:MM» (la hora local de la persona)
como cuerpo y los botones «Hecho» y «En 10 minutos», con un token de acción de un solo
uso (``app/core/push_action_token.py``) que el service worker manda a
``POST /v1/push/actions``.

``session``, ``now`` y ``notifier`` se inyectan en los tests.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.push_action_token import create_push_action_token
from app.enums import ReminderStatus
from app.models.reminder import Reminder
from app.models.user import User
from app.services.notifications import NotificationDelivery, PushAction, PushMessage
from app.services.preferences import notify_enabled
from app.services.reminders import close_occurrence, next_remind_at, occurrence_id
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session
from app.workflows._push import notifier_for, push_to_user, user_zone

logger = logging.getLogger(__name__)

DISPATCH_BATCH_SIZE = 200
# Un recordatorio vencido hace más que esto se marca ``sent`` sin avisar.
MAX_AGE = timedelta(minutes=30)
# Cuánto guarda el servicio de push el aviso si el dispositivo está apagado.
_REMINDER_TTL_S = 30 * 60
# Los botones del aviso (contrato con la web); ``action`` es lo que recibe /v1/push/actions.
REMINDER_ACTIONS = (
    PushAction(action="done", title="Hecho"),
    PushAction(action="snooze", title="En 10 minutos"),
)


@dataclass
class _Tally:
    dispatched: int = 0
    pushed: int = 0
    retried: int = 0
    failed: int = 0


def reminder_message(
    reminder_id: UUID, text: str, remind_local: datetime, *, action_token: str
) -> PushMessage:
    """El aviso de un recordatorio (contrato con la web): el texto como título (hasta 80
    caracteres, con «…»), «Recordatorio · HH:MM» como cuerpo, los botones y su token, a
    ``/hoy``. ``remind_local`` es la hora del recordatorio en el huso de la persona.
    """
    return PushMessage(
        title=text,
        body=f"Recordatorio · {remind_local:%H:%M}",
        url="/hoy",
        tag=f"reminder:{reminder_id}",
        ttl=_REMINDER_TTL_S,
        urgency="high",
        actions=REMINDER_ACTIONS,
        action_token=action_token,
    )


async def _dispatch_one(
    db: AsyncSession,
    reminder_id: UUID,
    *,
    now: datetime,
    notifier: NotificationDelivery,
    settings: Settings,
    tally: _Tally,
) -> None:
    stmt = (
        select(Reminder)
        .where(
            Reminder.id == reminder_id,
            Reminder.status == ReminderStatus.PENDING,
            # Otra vez, ya con el lock: una serie que otra corrida despachó, o que la persona
            # marcó hecha, sigue ``pending`` pero en la fecha siguiente.
            Reminder.remind_at <= now,
        )
        .with_for_update(skip_locked=True)
    )
    reminder = (await db.execute(stmt)).scalar_one_or_none()
    if reminder is None:
        return  # lo tomó otra corrida, o cambió de estado
    user = (
        await db.execute(
            select(User.preferences, User.time_zone).where(User.id == reminder.user_id)
        )
    ).one()
    zone = user_zone(user.time_zone)
    next_at = next_remind_at(reminder, tz=zone.key, now=now)
    # La fila de este aviso: la misma, o una propia si la serie sigue.
    alert_id = occurrence_id(reminder, next_at)
    if now - reminder.remind_at <= MAX_AGE:
        if notify_enabled(user.preferences, "reminders"):
            message = reminder_message(
                alert_id,
                reminder.text,
                reminder.remind_at.astimezone(zone),
                action_token=create_push_action_token(
                    user_id=reminder.user_id, reminder_id=alert_id, settings=settings, now=now
                ),
            )
            report = await push_to_user(db, reminder.user_id, message, notifier)
            tally.pushed += report.sent
            if report.only_transient_failures:
                tally.retried += 1
                return  # queda pending: el minuto siguiente se reintenta
    await close_occurrence(db, reminder, status=ReminderStatus.SENT, next_at=next_at)
    tally.dispatched += 1


async def _async_dispatch_due_reminders(
    *,
    session: AsyncSession | None = None,
    settings: Settings | None = None,
    now: datetime | None = None,
    notifier: NotificationDelivery | None = None,
    batch_size: int = DISPATCH_BATCH_SIZE,
) -> int:
    """Despacha los recordatorios vencidos y devuelve cuántos pasaron a ``sent``.

    Con ``session`` inyectada (tests) no commitea: el fixture hace el rollback.
    """
    current = now or datetime.now(UTC)
    cfg = settings or get_settings()

    async def _run(db: AsyncSession, notify: NotificationDelivery, *, commit: bool) -> int:
        ids = list(
            (
                await db.execute(
                    select(Reminder.id)
                    .where(
                        Reminder.status == ReminderStatus.PENDING,
                        Reminder.remind_at <= current,
                    )
                    .order_by(Reminder.remind_at.asc())
                    .limit(batch_size)
                )
            ).scalars()
        )
        tally = _Tally()
        for reminder_id in ids:
            try:
                async with db.begin_nested():
                    await _dispatch_one(
                        db,
                        reminder_id,
                        now=current,
                        notifier=notify,
                        settings=cfg,
                        tally=tally,
                    )
            except Exception as exc:
                tally.failed += 1
                logger.error(
                    "dispatch_due_reminders: falló reminder_id=%s: %s",
                    reminder_id,
                    type(exc).__name__,
                )
            if commit:
                await db.commit()
        logger.info(
            "dispatch_due_reminders: due=%d dispatched=%d pushed=%d retried=%d failed=%d",
            len(ids),
            tally.dispatched,
            tally.pushed,
            tally.retried,
            tally.failed,
        )
        return tally.dispatched

    async with notifier_for(cfg, notifier) as notify:
        if session is not None:
            return await _run(session, notify, commit=False)
        async with worker_session(cfg) as db_session:
            return await _run(db_session, notify, commit=True)


@celery_app.task(bind=True, name="workflows.dispatch_due_reminders")
def dispatch_due_reminders(self) -> None:  # bind=True, self no se usa (sin retry)
    """Task Celery: despacha los recordatorios vencidos (cada minuto vía beat).

    Un fallo no tumba el worker; se loguea solo el tipo de la excepción (regla 4a).
    """
    try:
        dispatched = asyncio.run(_async_dispatch_due_reminders())
        logger.info("dispatch_due_reminders: dispatched=%d", dispatched)
    except Exception as exc:
        logger.error(
            "dispatch_due_reminders: fallo al despachar recordatorios: %s (sin datos de usuario)",
            type(exc).__name__,
        )
