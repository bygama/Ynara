"""Reconciliación diaria de las suscripciones con Mercado Pago (ADR-043).

Dos tasks, con el mismo fan-out que la sincronización de Google Calendar:

- ``workflows.reconcile_subscriptions``: la tarea del beat (una vez por día). Lista las
  suscripciones ``pending``, ``authorized`` o ``paused`` con preapproval y encola una task
  por cada una, escalonadas, para no pegarle a Mercado Pago todas juntas ni pasar el
  ``task_soft_time_limit`` con muchas suscripciones.
- ``workflows.reconcile_subscription``: re-pide UNA suscripción a Mercado Pago y la aplica
  con ``apply_preapproval``, el mismo lugar que usan el webhook y ``/sync``.

Así el sistema anda aunque los webhooks no lleguen (la configuración del webhook para
Suscripciones es ambigua en la doc de Mercado Pago): un cobro mensual extiende
``premium_until`` a más tardar al día siguiente, y una baja o una suscripción vencida allá se
refleja acá. Depende de las credenciales, no de ``BILLING_ENABLED``: con el cobro apagado
sigue mirando las suscripciones que ya existen (una baja o un cobro allá se reflejan acá).
Sin credenciales no hace nada (ni abre la base ni le habla a Mercado Pago).

Política de fiabilidad: at-most-once, como el resto de las tasks operativas. Es seguro:
``apply_preapproval`` es idempotente y la corrida del día siguiente vuelve a mirar todo. Se
loguean solo ids opacos y el código o el tipo del error (regla #4), nunca un cuerpo ni el
mail.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.enums import SubscriptionStatus
from app.integrations.mercadopago import (
    REQUEST_TIMEOUT,
    MercadoPagoClient,
    MercadoPagoError,
    MercadoPagoNotFoundError,
)
from app.models.subscription import Subscription
from app.services.billing import apply_preapproval
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session

logger = logging.getLogger(__name__)

__all__ = ["reconcile_subscription", "reconcile_subscriptions"]

_RECONCILED_STATUSES = (
    SubscriptionStatus.PENDING,
    SubscriptionStatus.AUTHORIZED,
    SubscriptionStatus.PAUSED,
)

# Ventana en segundos sobre la que el fan-out escalona las tasks por suscripción.
_FANOUT_SPREAD_SECONDS = 600


async def _reconcile_with(
    session: AsyncSession, subscription_id: UUID, client: MercadoPagoClient, settings: Settings
) -> bool:
    """Re-pide y aplica una suscripción. ``True`` si la aplicó. No commitea la última fase.

    Commitea la lectura antes de llamar a Mercado Pago: sin transacción abierta en el medio.
    """
    provider_id = await session.scalar(
        select(Subscription.provider_id).where(
            Subscription.id == subscription_id,
            Subscription.status.in_(_RECONCILED_STATUSES),
        )
    )
    await session.commit()
    if provider_id is None:
        return False
    try:
        preapproval = await client.get_preapproval(provider_id)
    except MercadoPagoNotFoundError:
        return False
    applied = await apply_preapproval(
        session, preapproval, settings=settings, now=datetime.now(UTC)
    )
    return applied is not None


async def _async_reconcile_one(
    subscription_id: UUID,
    *,
    session: AsyncSession | None = None,
    client: MercadoPagoClient | None = None,
    settings: Settings | None = None,
) -> bool:
    """Reconcilia una suscripción. ``False`` sin credenciales o si no hubo nada.

    Con ``session`` y ``client`` inyectados (tests) los usa y NO commitea ni cierra nada; sin
    ellos arma el engine ``NullPool`` y un ``httpx.AsyncClient`` propio, y commitea al salir.
    """
    cfg = settings or get_settings()
    if not cfg.billing_provider_configured:
        return False
    if session is not None and client is not None:
        return await _reconcile_with(session, subscription_id, client, cfg)
    http = httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=False)
    try:
        real_client = MercadoPagoClient(
            http,
            access_token=cfg.mp_access_token.get_secret_value(),
            base_url=cfg.mp_api_base_url,
        )
        async with worker_session(cfg) as db_session:
            return await _reconcile_with(db_session, subscription_id, real_client, cfg)
    finally:
        await http.aclose()


@celery_app.task(bind=True, name="workflows.reconcile_subscription")
def reconcile_subscription(self, subscription_id: str) -> None:  # bind=True, sin retry
    """Task Celery: re-pide y aplica una suscripción (best-effort)."""
    try:
        applied = asyncio.run(_async_reconcile_one(UUID(subscription_id)))
        logger.info("reconcile_subscription: subscription=%s applied=%s", subscription_id, applied)
    except MercadoPagoError as exc:
        logger.warning(
            "reconcile_subscription: subscription=%s error=%s", subscription_id, exc.code
        )
    except Exception as exc:
        # logger.error (NO logger.exception): el traceback podría arrastrar datos.
        logger.error(
            "reconcile_subscription: fallo (subscription=%s): %s",
            subscription_id,
            type(exc).__name__,
        )


async def _live_subscription_ids(
    session: AsyncSession | None = None, settings: Settings | None = None
) -> list[UUID]:
    stmt = select(Subscription.id).where(
        Subscription.status.in_(_RECONCILED_STATUSES),
        Subscription.provider_id.is_not(None),
    )
    if session is not None:
        return list((await session.scalars(stmt)).all())
    async with worker_session(settings or get_settings()) as db_session:
        return list((await db_session.scalars(stmt)).all())


@celery_app.task(bind=True, name="workflows.reconcile_subscriptions")
def reconcile_subscriptions(self) -> None:  # bind=True, self no se usa (sin retry)
    """Task del beat (diaria): encola la reconciliación de cada suscripción viva."""
    try:
        if not get_settings().billing_provider_configured:
            return
        subscription_ids = asyncio.run(_live_subscription_ids())
        for index, subscription_id in enumerate(subscription_ids):
            reconcile_subscription.apply_async(
                args=[str(subscription_id)], countdown=index % _FANOUT_SPREAD_SECONDS
            )
        logger.info("reconcile_subscriptions: encoladas=%d", len(subscription_ids))
    except Exception as exc:
        logger.error("reconcile_subscriptions: fallo al encolar: %s", type(exc).__name__)
