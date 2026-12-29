"""Ajustes de la cuenta en ``users.preferences`` (JSONB): merge y lectura tipada.

Sin framework (regla de ``app/services/``): funciones puras sobre el ``dict`` de la
columna, más ``paused_users`` (una consulta con la sesión que recibe). Las usan
``PATCH /v1/users/me`` (merge de ``PreferencesPatch``), el onboarding (merge de lo
operativo), el chat y el cierre de sesiones (``memory_paused`` / ``paused_users``), la
voz (``voice_speed``) y los despachos de avisos (``notify_enabled``, ``events_lead_minutes``,
``daily_brief_time``).

La columna es un ``dict`` libre: las filas viejas tienen ``{}`` y nada garantiza la forma
de lo guardado, así que los lectores toleran un valor ausente o de otro tipo y caen al
default en vez de fallar el request.
"""

from __future__ import annotations

import math
import re
from collections.abc import Collection, Mapping
from datetime import time
from typing import Any, Literal, get_args
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from app.schemas.user import (
    DAILY_TIME_PATTERN,
    VOICE_SPEED_MAX,
    VOICE_SPEED_MIN,
    NotifyLeadMinutes,
    PreferencesPatch,
)

# ``a11y`` completo de partida cuando la cuenta todavía no tiene uno guardado (no pasó por
# el onboarding): los mismos defaults de la app. El front valida ``a11y`` con los tres
# campos requeridos, así que un merge nunca deja uno a medias.
_A11Y_DEFAULTS: dict[str, Any] = {"text_size": "md", "high_contrast": False, "motion": "auto"}


def merge_preferences(current: Mapping[str, Any] | None, patch: PreferencesPatch) -> dict[str, Any]:
    """``current`` con los campos de ``patch`` encima, en un ``dict`` NUEVO.

    Solo cambia lo que el patch trae con valor (``null`` = no tocar); ``a11y`` se mergea
    campo por campo, sobre los defaults si la cuenta no tenía uno (queda completo). Las
    claves que el patch no conoce (``interested_modes`` del onboarding, u otras) quedan
    como estaban. Devuelve un dict nuevo a propósito: la
    columna JSONB no es mutable-tracked, así que reasignarla es lo que la marca sucia.
    """
    merged: dict[str, Any] = dict(current or {})
    changes = patch.model_dump(exclude_none=True, exclude={"a11y"})
    merged.update(changes)
    if patch.a11y is not None:
        a11y_changes = patch.a11y.model_dump(exclude_none=True)
        if a11y_changes:
            saved = merged.get("a11y")
            base = {**_A11Y_DEFAULTS, **(saved if isinstance(saved, Mapping) else {})}
            merged["a11y"] = {**base, **a11y_changes}
    return merged


def memory_paused(preferences: Mapping[str, Any] | None) -> bool:
    """``True`` solo si la persona pausó la memoria (``memory_paused is True``)."""
    return (preferences or {}).get("memory_paused") is True


async def paused_users(session: AsyncSession, user_ids: Collection[UUID]) -> set[UUID]:
    """De ``user_ids``, los que tienen la memoria en pausa (una sola consulta).

    No ataja errores: lo seguro ante una falla de lectura es NO consolidar, y eso lo
    decide cada caller (el cierre de sesión y la tarea de consolidación).
    """
    if not user_ids:
        return set()
    rows = await session.execute(
        select(User.id, User.preferences).where(User.id.in_(list(user_ids)))
    )
    return {user_id for user_id, preferences in rows if memory_paused(preferences)}


def voice_speed(preferences: Mapping[str, Any] | None) -> float | None:
    """La velocidad de la voz guardada, acotada a ``[VOICE_SPEED_MIN, VOICE_SPEED_MAX]``.

    ``None`` si no hay (o lo guardado no es un número finito): la voz va a la velocidad
    del proveedor. Un ``bool`` no cuenta como número.
    """
    raw = (preferences or {}).get("voice_speed")
    if isinstance(raw, bool) or not isinstance(raw, int | float) or not math.isfinite(raw):
        return None
    return min(max(float(raw), VOICE_SPEED_MIN), VOICE_SPEED_MAX)


NotifyKind = Literal["reminders", "events", "daily"]


def notify_enabled(preferences: Mapping[str, Any] | None, kind: NotifyKind) -> bool:
    """``True`` salvo que la persona haya apagado ese tipo de aviso (``notify_<kind>``).

    Default prendido (ADR-042): una cuenta sin la clave, o con algo que no es ``false``,
    recibe el aviso si tiene una suscripción. Solo un ``false`` guardado lo apaga.
    """
    return (preferences or {}).get(f"notify_{kind}") is not False


EVENTS_LEAD_CHOICES: tuple[int, ...] = get_args(NotifyLeadMinutes)
EVENTS_LEAD_DEFAULT = 10
DAILY_TIME_DEFAULT = time(8, 30)


def events_lead_minutes(preferences: Mapping[str, Any] | None) -> int:
    """Con cuántos minutos de anticipación avisar un evento (``notify_events_lead_min``)."""
    raw = (preferences or {}).get("notify_events_lead_min")
    if isinstance(raw, int) and raw in EVENTS_LEAD_CHOICES:
        return raw
    return EVENTS_LEAD_DEFAULT


def daily_brief_time(preferences: Mapping[str, Any] | None) -> time:
    """La hora local de «Tu día» (``notify_daily_time``)."""
    raw = (preferences or {}).get("notify_daily_time")
    if isinstance(raw, str) and re.fullmatch(DAILY_TIME_PATTERN, raw):
        return time.fromisoformat(raw)
    return DAILY_TIME_DEFAULT
