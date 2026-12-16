"""Los botones del aviso de un recordatorio: «Hecho» y «En 10 minutos» (ADR-042).

``POST /v1/push/actions`` valida el token de acción y llama acá con el ``user_id`` y el
``reminder_id`` del token. Todo pasa por ``ReminderStore`` ligado a ese usuario: un token
cuyo recordatorio ya no existe, o es de otra persona, no encuentra nada.

- ``done``: el recordatorio pasa a ``done`` (como cerrarlo desde Hoy).
- ``snooze``: ``remind_at`` pasa a ahora + 10 minutos y vuelve a ``pending``; el despacho
  lo avisa de nuevo, con un token nuevo.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import ReminderStatus
from app.services.reminders import ReminderStore

__all__ = ["SNOOZE", "PushActionKind", "apply_push_action"]

PushActionKind = Literal["done", "snooze"]
SNOOZE = timedelta(minutes=10)


async def apply_push_action(
    session: AsyncSession,
    *,
    user_id: UUID,
    reminder_id: UUID,
    action: PushActionKind,
    now: datetime,
) -> bool:
    """Aplica el botón. ``False`` si el recordatorio ya no existe o no es de ``user_id``.

    Solo ``flush``: el commit lo da el router.
    """
    if action == "done":
        updates: dict[str, object] = {"status": ReminderStatus.DONE}
    else:
        updates = {"remind_at": now + SNOOZE, "status": ReminderStatus.PENDING}
    updated = await ReminderStore(session, user_id).update_reminder(reminder_id, updates, now=now)
    return updated is not None
