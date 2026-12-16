"""Piezas compartidas de los despachos de avisos por Web Push (ADR-042).

- ``push_to_user``: manda un aviso a las suscripciones con claves de una persona y borra
  las que el servicio de push dio por muertas (404/410).
- ``worker_token_store``: el ``TokenStore`` de Redis de una corrida (la marca de "una sola
  vez" de los avisos de eventos y del resumen de la mañana), cerrado al salir.
- ``user_zone``: el huso de la persona, con el de la app si el guardado no es válido.
- ``notifier_for``: el notifier inyectado (tests) o el que arma ``open_notifier``.

Privacidad (regla 4a): nada de esto loguea texto ni endpoints.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import redis.asyncio as aioredis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.constants import APP_TIMEZONE
from app.core.token_store import RedisTokenStore, TokenStore
from app.services.devices import DeviceTokenStore, delete_endpoints
from app.services.notifications import (
    DeliveryReport,
    NotificationDelivery,
    PushMessage,
    open_notifier,
)

__all__ = ["notifier_for", "push_to_user", "user_zone", "worker_token_store"]


async def push_to_user(
    session: AsyncSession,
    user_id: UUID,
    message: PushMessage,
    notifier: NotificationDelivery,
) -> DeliveryReport:
    """Manda ``message`` a las suscripciones de ``user_id``. Solo ``flush`` de los borrados."""
    targets = await DeviceTokenStore(session, user_id).web_push_targets()
    if not targets:
        return DeliveryReport()
    report = await notifier.send(targets=targets, message=message)
    if report.gone:
        await delete_endpoints(session, report.gone)
    return report


@asynccontextmanager
async def worker_token_store(settings: Settings) -> AsyncIterator[TokenStore]:
    """Un ``RedisTokenStore`` para la corrida de una task, con su conexión cerrada al final."""
    redis = aioredis.from_url(settings.redis_url)
    try:
        yield RedisTokenStore(redis)
    finally:
        await redis.aclose()


def user_zone(name: str | None) -> ZoneInfo:
    """``ZoneInfo`` del huso guardado; el de la app si falta o no existe."""
    try:
        return ZoneInfo(name or APP_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(APP_TIMEZONE)


@asynccontextmanager
async def notifier_for(
    settings: Settings, injected: NotificationDelivery | None
) -> AsyncIterator[NotificationDelivery]:
    """``injected`` si vino (tests); si no, la entrega activa con su cliente HTTP."""
    if injected is not None:
        yield injected
        return
    async with open_notifier(settings) as notifier:
        yield notifier
