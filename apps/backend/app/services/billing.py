"""Cobro de Premium con Mercado Pago (ADR-043): checkout, estado, baja y otorgamiento manual.

Sin FastAPI: recibe la sesión, el cliente de Mercado Pago, el store y la config por argumento.

**Un solo lugar aplica lo que dice Mercado Pago**: ``apply_preapproval``. Lo usan el
webhook, ``/sync``, el checkout, la baja, el borrado de la cuenta y la reconciliación
diaria. Nunca se le cree a un cuerpo recibido: siempre se aplica un preapproval pedido a la
API con el token propio, se mapea por ``external_reference`` (el ``subscriptions.id`` opaco) y
se descarta si no es el plan propio (monto, moneda y frecuencia).

**Premium solo por un cobro confirmado** (ADR-043 D5): un preapproval ``authorized`` no
alcanza. Con un cobro aprobado (el del webhook ``subscription_authorized_payment`` o el último
cobro del ``summarized`` del preapproval), ``premium_until`` pasa a ``min(cobro + 31 días,
ahora + 62 días) + BILLING_GRACE_DAYS``. Sin cobro confirmado, el paso a ``authorized`` da
como mucho ``ahora + BILLING_GRACE_DAYS``, una sola vez por suscripción: dar de alta y de baja
no regala un mes. Las fechas de Mercado Pago fuera de ``[ahora - 31 días, ahora + 62 días]``
se ignoran.

**Sin transacciones abiertas durante una llamada a Mercado Pago** (ADR-043 D5): primero se
lee (y se commitea la lectura), después se le pide a Mercado Pago sin locks, y recién después
se aplica en una transacción corta. Por eso estas funciones commitean entre fases; la
última fase la commitea el router o la task.

Carreras y orden de los locks:

- ``apply_preapproval`` toma ``SELECT … FOR UPDATE`` sobre la fila de ``subscriptions`` y
  después actualiza ``users``. Cuando una transacción aplica varias, lo hace en orden de
  ``subscriptions.id``: siempre suscripciones (por id) y después ``users``, así ``/sync`` y un
  webhook simultáneos no se cruzan. El admin toca solo ``users``.
- ``premium_until`` se extiende con un solo ``UPDATE … SET premium_until =
  GREATEST(premium_until, :nuevo)``: nunca se acorta, ni por un preapproval viejo aplicado
  tarde ni contra el otorgamiento del admin o el de otra suscripción.
- Dos checkouts del mismo usuario quedan en serie con una marca en Redis (``SET NX``, 60 s),
  no con un lock de la base: el checkout habla con Mercado Pago en el medio. Si Redis cae,
  sigue (el rate-limit y la clave de idempotencia del alta acotan el daño).

Privacidad (regla #4): el mail del pagador solo va a Mercado Pago en el alta; no se guarda,
no se loguea y no va a ``admin_audit``. Los logs llevan ids opacos y nombres de error.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.token_store import TokenStore, TokenStoreUnavailableError
from app.core.voice_quota import speech_chars_used, stt_seconds_used
from app.enums import SubscriptionStatus
from app.integrations.mercadopago import (
    AuthorizedPayment,
    MercadoPagoClient,
    MercadoPagoError,
    MercadoPagoNotFoundError,
    MercadoPagoRejectedError,
    Preapproval,
)
from app.llm.pricing import MICROS_PER_USD
from app.models.admin_audit import AdminAudit
from app.models.subscription import Subscription
from app.models.user import User
from app.schemas.billing import (
    BillingMeOut,
    BillingPremiumUsageOut,
    BillingSubscriptionOut,
    BillingUsageOut,
)
from app.services.plans import Plan, PlanLimits, effective_plan, plan_limits
from app.services.usage import LlmUsageStore, usage_day

logger = logging.getLogger(__name__)

__all__ = [
    "PREAPPROVAL_REASON",
    "BillingUnavailableError",
    "CheckoutError",
    "CheckoutInProgressError",
    "NoActiveSubscriptionError",
    "PayerEmailRequiredError",
    "SubscriptionActiveError",
    "WebhookOutcome",
    "apply_preapproval",
    "billing_overview",
    "cancel_for_account_deletion",
    "cancel_subscriptions",
    "handle_webhook",
    "premium_until_for_charge",
    "set_premium_until",
    "start_checkout",
    "sync_subscriptions",
]

# Lo que ve la persona en Mercado Pago (y en el resumen de la tarjeta).
PREAPPROVAL_REASON = "Ynara Premium"

# Ventana en la que un segundo checkout reusa la ``pending`` recién creada (un doble toque,
# una pestaña repetida). Pasada, la ``pending`` se da de baja y se crea otra: el reintento
# típico es corregir el mail del pagador, y la vieja quedó atada al mail que no coincidía.
_PENDING_REUSE_WINDOW = timedelta(minutes=2)

# Fechas que se aceptan de Mercado Pago, relativas a ahora. Afuera se ignoran (y así ninguna
# fecha rara desborda un ``datetime``).
_DATE_PAST = timedelta(days=31)
_DATE_FUTURE = timedelta(days=62)
# Lo que cubre un cobro mensual.
_CHARGE_PERIOD = timedelta(days=31)

# El plan propio: lo que se manda en el alta. Un preapproval con otro monto, otra moneda u
# otra frecuencia no es una suscripción a Premium y no se aplica.
_CURRENCY = "ARS"
_FREQUENCY = 1
_FREQUENCY_TYPE = "months"

# Estados en que una suscripción todavía puede cambiar en Mercado Pago.
_LIVE_STATUSES = (
    SubscriptionStatus.PENDING,
    SubscriptionStatus.AUTHORIZED,
    SubscriptionStatus.PAUSED,
)

# Tipos de notificación del webhook (``type`` o, en el formato viejo, ``topic``).
_PREAPPROVAL_TOPICS = frozenset({"subscription_preapproval", "preapproval"})
_AUTHORIZED_PAYMENT_TOPICS = frozenset({"subscription_authorized_payment"})

# Marca de Redis que pone en serie los checkouts de un usuario.
_CHECKOUT_LOCK_PREFIX = "billing:checkout:lock:"
_CHECKOUT_LOCK_TTL_SECONDS = 60


class CheckoutError(Exception):
    """Base de los rechazos del checkout y la baja (sin datos de la persona)."""


class PayerEmailRequiredError(CheckoutError):
    """La cuenta no tiene mail y el pedido no trajo ``payer_email``."""


class SubscriptionActiveError(CheckoutError):
    """Ya hay una suscripción ``authorized``: no se cobra dos veces."""


class CheckoutInProgressError(CheckoutError):
    """Hay otro checkout del mismo usuario en curso."""


class NoActiveSubscriptionError(CheckoutError):
    """No hay una suscripción que dar de baja."""


class BillingUnavailableError(Exception):
    """Hay suscripciones vivas en Mercado Pago y no hay credenciales para darlas de baja."""


@dataclass(frozen=True)
class WebhookOutcome:
    """Qué hizo el webhook: ``applied`` si actualizó una suscripción nuestra."""

    applied: bool


@dataclass(frozen=True)
class _LiveRow:
    id: UUID
    status: SubscriptionStatus
    provider_id: str | None
    created_at: datetime


def _status(raw: str | None) -> SubscriptionStatus | None:
    try:
        return SubscriptionStatus(raw) if raw is not None else None
    except ValueError:
        return None


def _in_window(value: datetime | None, now: datetime) -> datetime | None:
    """``value`` si está en ``[now - 31 días, now + 62 días]``; si no, ``None``."""
    if value is None or not now - _DATE_PAST <= value <= now + _DATE_FUTURE:
        return None
    return value


def _is_our_plan(preapproval: Preapproval, settings: Settings) -> bool:
    """Monto, moneda y frecuencia del plan propio. Lo que falta cuenta como distinto."""
    return (
        preapproval.amount == Decimal(settings.billing_premium_price_ars)
        and preapproval.currency_id == _CURRENCY
        and preapproval.frequency == _FREQUENCY
        and preapproval.frequency_type == _FREQUENCY_TYPE
    )


def _confirmed_charge(
    preapproval: Preapproval, payment: AuthorizedPayment | None, now: datetime
) -> datetime | None:
    """La fecha del último cobro aprobado, o ``None`` si no hay uno confirmado y reciente.

    Un cobro autorizado aprobado (del webhook) vale con su fecha o, si no la trae, ahora. Si
    no, el ``summarized`` del preapproval: al menos un cobro y la fecha del último.
    """
    if payment is not None and payment.approved and payment.preapproval_id == preapproval.id:
        if payment.charged_at is None:
            return now
        return _in_window(payment.charged_at, now)
    if preapproval.charged_quantity is not None and preapproval.charged_quantity >= 1:
        return _in_window(preapproval.last_charged_date, now)
    return None


def premium_until_for_charge(charged_at: datetime, *, now: datetime, grace_days: int) -> datetime:
    """Hasta cuándo da Premium un cobro: un mes desde el cobro, nunca más de 62 días desde
    ahora, más la gracia."""
    return min(charged_at + _CHARGE_PERIOD, now + _DATE_FUTURE) + timedelta(days=grace_days)


async def apply_preapproval(
    session: AsyncSession,
    preapproval: Preapproval,
    *,
    settings: Settings,
    now: datetime,
    payment: AuthorizedPayment | None = None,
) -> Subscription | None:
    """Aplica un preapproval pedido a Mercado Pago a su fila. ``None`` si no es nuestro.

    Mapea por ``external_reference`` (= ``subscriptions.id``) con la fila bloqueada
    (``FOR UPDATE``, releída de la base). No aplica un preapproval de otro plan, ni enlaza
    una fila ``cancelled`` que nunca tuvo preapproval. Actualiza ``status`` y
    ``next_payment_date`` (solo si está en la ventana); ``cancelled`` es terminal.

    ``premium_until`` (nunca se acorta):

    - con un cobro confirmado (``payment`` aprobado o el ``summarized``), hasta
      ``premium_until_for_charge``, en cualquier estado: lo cobrado se respeta;
    - sin cobro, al pasar a ``authorized``, hasta ``ahora + BILLING_GRACE_DAYS``, solo si
      la persona no tuvo otra suscripción en los últimos ``_CHARGE_PERIOD`` (si no, repetir
      checkout y baja cada pocos días daría Premium sin cobrar);
    - nada más: ``next_payment_date`` sola no da Premium.

    Idempotente: aplicar dos veces el mismo preapproval deja lo mismo.
    """
    try:
        subscription_id = UUID(preapproval.external_reference or "")
    except ValueError:
        return None
    subscription = await session.scalar(
        select(Subscription)
        .where(Subscription.id == subscription_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if subscription is None:
        return None
    if not _is_our_plan(preapproval, settings):
        logger.warning("billing: preapproval de otro plan para subscription=%s", subscription.id)
        return None
    if subscription.provider_id is None:
        if subscription.status is SubscriptionStatus.CANCELLED:
            # Se canceló antes de tener preapproval (el alta falló): no se enlaza.
            return None
        subscription.provider_id = preapproval.id
    elif subscription.provider_id != preapproval.id:
        # La referencia es nuestra pero el preapproval es otro: no se mezcla.
        logger.warning("billing: preapproval distinto para subscription=%s", subscription.id)
        return None

    previous = subscription.status
    status = _status(preapproval.status)
    if status is None:
        logger.warning("billing: estado desconocido para subscription=%s", subscription.id)
    elif previous is not SubscriptionStatus.CANCELLED:
        # ``cancelled`` es terminal: un preapproval viejo aplicado tarde no la revive.
        subscription.status = status
        subscription.next_payment_date = _in_window(preapproval.next_payment_date, now)
        if status is SubscriptionStatus.CANCELLED:
            subscription.cancelled_at = now

    grace_days = settings.billing_grace_days
    charged_at = _confirmed_charge(preapproval, payment, now)
    until: datetime | None = None
    if charged_at is not None:
        until = premium_until_for_charge(charged_at, now=now, grace_days=grace_days)
    elif (
        subscription.status is SubscriptionStatus.AUTHORIZED
        and previous is not SubscriptionStatus.AUTHORIZED
        and grace_days > 0
        and not await _had_recent_subscription(session, subscription, now)
    ):
        until = now + timedelta(days=grace_days)
    if until is not None:
        await session.execute(
            update(User)
            .where(User.id == subscription.user_id)
            .values(premium_until=func.greatest(User.premium_until, until))
        )
    return subscription


async def _had_recent_subscription(
    session: AsyncSession, subscription: Subscription, now: datetime
) -> bool:
    """¿La persona tuvo otra suscripción creada en los últimos ``_CHARGE_PERIOD``?"""
    other = await session.scalar(
        select(Subscription.id)
        .where(
            Subscription.user_id == subscription.user_id,
            Subscription.id != subscription.id,
            Subscription.created_at > now - _CHARGE_PERIOD,
        )
        .limit(1)
    )
    return other is not None


async def _apply_all(
    session: AsyncSession,
    items: Sequence[tuple[Preapproval, AuthorizedPayment | None]],
    *,
    settings: Settings,
    now: datetime,
) -> int:
    """Aplica varios en orden de ``external_reference`` (el orden de los locks). Cuántos."""
    applied = 0
    for preapproval, payment in sorted(items, key=lambda item: item[0].external_reference or ""):
        if await apply_preapproval(
            session, preapproval, settings=settings, now=now, payment=payment
        ):
            applied += 1
    return applied


async def _fetch(client: MercadoPagoClient, provider_ids: Sequence[str]) -> list[Preapproval]:
    """Pide cada preapproval a Mercado Pago. Un 404 se saltea; otro error sube."""
    fetched: list[Preapproval] = []
    for provider_id in provider_ids:
        try:
            fetched.append(await client.get_preapproval(provider_id))
        except MercadoPagoNotFoundError:
            continue
    return fetched


async def _live_rows(session: AsyncSession, user_id: UUID) -> list[_LiveRow]:
    """Las suscripciones vivas del usuario, de la más nueva a la más vieja.

    Commitea la lectura: lo que sigue habla con Mercado Pago sin una transacción abierta.
    """
    rows = await session.execute(
        select(
            Subscription.id,
            Subscription.status,
            Subscription.provider_id,
            Subscription.created_at,
        )
        .where(Subscription.user_id == user_id, Subscription.status.in_(_LIVE_STATUSES))
        .order_by(Subscription.created_at.desc())
    )
    live = [_LiveRow(*row) for row in rows]
    await session.commit()
    return live


async def _cancel_one(
    session: AsyncSession,
    row: _LiveRow,
    *,
    client: MercadoPagoClient | None,
    settings: Settings,
    now: datetime,
) -> None:
    """Da de baja una suscripción en Mercado Pago (si llegó a crearse) y en la fila.

    La llamada va sin transacción abierta; después se aplica y se commitea. Un 404 de
    Mercado Pago es que ya no existe allá: la fila se cancela igual. Otro error sube sin
    tocar la fila.
    """
    preapproval: Preapproval | None = None
    if row.provider_id is not None:
        if client is None:
            raise BillingUnavailableError
        try:
            preapproval = await client.cancel_preapproval(row.provider_id)
        except MercadoPagoNotFoundError:
            preapproval = None
    if preapproval is not None:
        await apply_preapproval(session, preapproval, settings=settings, now=now)
    await session.execute(
        update(Subscription)
        .where(Subscription.id == row.id, Subscription.status != SubscriptionStatus.CANCELLED)
        .values(status=SubscriptionStatus.CANCELLED, cancelled_at=now)
    )
    await session.commit()


async def start_checkout(
    session: AsyncSession,
    *,
    user_id: UUID,
    payer_email: str | None,
    client: MercadoPagoClient,
    store: TokenStore,
    settings: Settings,
    now: datetime,
) -> str:
    """Crea (o reusa) la suscripción ``pending`` y devuelve el ``init_point`` del checkout.

    En serie por usuario (marca en Redis). Antes de tocar nada re-pide a Mercado Pago las
    suscripciones vivas y las aplica: si alguna quedó ``authorized`` (se acaba de pagar), 409
    lógico. Una ``pending`` de hace menos de ``_PENDING_REUSE_WINDOW`` que sigue ``pending``
    se reusa; recién después las demás ``pending`` y las ``paused`` se dan de baja allá (la
    nueva las reemplaza; una ``paused`` reanudada cobraría dos veces). Si Mercado Pago falla
    en el alta, la fila nueva queda ``cancelled`` y la excepción sube.

    Raises:
        PayerEmailRequiredError, SubscriptionActiveError, CheckoutInProgressError,
        MercadoPagoError.
    """
    lock_key = f"{_CHECKOUT_LOCK_PREFIX}{user_id}"
    try:
        claimed = await store.claim_flag(lock_key, ttl_seconds=_CHECKOUT_LOCK_TTL_SECONDS)
    except TokenStoreUnavailableError:
        claimed = True  # fail-open: sin Redis no hay marca que respetar ni que borrar.
    if not claimed:
        raise CheckoutInProgressError
    try:
        return await _checkout(
            session,
            user_id=user_id,
            payer_email=payer_email,
            client=client,
            settings=settings,
            now=now,
        )
    finally:
        await store.delete(lock_key)


async def _checkout(
    session: AsyncSession,
    *,
    user_id: UUID,
    payer_email: str | None,
    client: MercadoPagoClient,
    settings: Settings,
    now: datetime,
) -> str:
    email = payer_email or await session.scalar(select(User.email).where(User.id == user_id))
    if not email:
        raise PayerEmailRequiredError

    # 1. Lo que dice Mercado Pago ahora de cada suscripción viva (una recién pagada incluida).
    before = await _live_rows(session, user_id)
    fetched = await _fetch(client, [row.provider_id for row in before if row.provider_id])
    await _apply_all(session, [(p, None) for p in fetched], settings=settings, now=now)
    await session.commit()
    live = await _live_rows(session, user_id)
    if any(row.status is SubscriptionStatus.AUTHORIZED for row in live):
        raise SubscriptionActiveError

    # 2. Un doble toque reusa la ``pending`` recién creada.
    current = {preapproval.id: preapproval for preapproval in fetched}
    for row in live:
        preapproval = current.get(row.provider_id or "")
        if (
            row.status is SubscriptionStatus.PENDING
            and preapproval is not None
            and preapproval.init_point is not None
            and now - row.created_at < _PENDING_REUSE_WINDOW
        ):
            return preapproval.init_point

    # 3. Las demás se dan de baja allá antes de crear la nueva.
    for row in live:
        await _cancel_one(session, row, client=client, settings=settings, now=now)

    # 4. La fila nueva (commiteada antes del alta: su id es el ``external_reference``).
    subscription = Subscription(user_id=user_id, status=SubscriptionStatus.PENDING)
    session.add(subscription)
    await session.commit()
    try:
        preapproval = await client.create_preapproval(
            external_reference=str(subscription.id),
            payer_email=email,
            amount_ars=settings.billing_premium_price_ars,
            back_url=f"{settings.web_app_url}/tu?plan=vuelta",
            reason=PREAPPROVAL_REASON,
        )
        if preapproval.init_point is None:
            raise MercadoPagoRejectedError
    except MercadoPagoError:
        subscription.status = SubscriptionStatus.CANCELLED
        subscription.cancelled_at = now
        raise
    subscription.provider_id = preapproval.id
    subscription.next_payment_date = _in_window(preapproval.next_payment_date, now)
    logger.info("billing checkout: user=%s subscription=%s", user_id, subscription.id)
    return preapproval.init_point


async def sync_subscriptions(
    session: AsyncSession,
    *,
    user_id: UUID,
    client: MercadoPagoClient,
    settings: Settings,
    now: datetime,
) -> int:
    """Vuelve a pedir a Mercado Pago las suscripciones vivas del usuario y las aplica.

    Devuelve cuántas aplicó. Un 404 se saltea (no existe allá); otro error sube. No
    commitea la última fase.
    """
    live = await _live_rows(session, user_id)
    fetched = await _fetch(client, [row.provider_id for row in live if row.provider_id])
    return await _apply_all(session, [(p, None) for p in fetched], settings=settings, now=now)


async def cancel_subscriptions(
    session: AsyncSession,
    *,
    user_id: UUID,
    client: MercadoPagoClient,
    settings: Settings,
    now: datetime,
) -> None:
    """La baja: da de baja en Mercado Pago todas las suscripciones vivas del usuario.

    Un paso, sin confirmaciones (Res. 316/2018). ``premium_until`` no se acorta: el período
    cobrado sigue hasta su fecha.

    Raises:
        NoActiveSubscriptionError: no hay ninguna viva.
        MercadoPagoError: Mercado Pago falló (las que ya se dieron de baja quedan así).
    """
    live = await _live_rows(session, user_id)
    if not live:
        raise NoActiveSubscriptionError
    for row in live:
        await _cancel_one(session, row, client=client, settings=settings, now=now)
    logger.info("billing cancel: user=%s subscriptions=%d", user_id, len(live))


async def cancel_for_account_deletion(
    session: AsyncSession,
    *,
    user_id: UUID,
    client: MercadoPagoClient | None,
    settings: Settings,
    now: datetime,
) -> None:
    """Antes de borrar la cuenta: da de baja en Mercado Pago sus suscripciones vivas.

    Sin esto, la persona seguiría pagando una cuenta que ya no existe. No depende de
    ``BILLING_ENABLED``: alcanza con las credenciales. Sin suscripciones vivas, no hace nada.

    Raises:
        BillingUnavailableError: hay una viva en Mercado Pago y no hay credenciales.
        MercadoPagoError: Mercado Pago falló; el borrado no tiene que seguir.
    """
    for row in await _live_rows(session, user_id):
        await _cancel_one(session, row, client=client, settings=settings, now=now)


async def handle_webhook(
    session: AsyncSession,
    *,
    topic: str | None,
    data_id: str | None,
    client: MercadoPagoClient,
    settings: Settings,
    now: datetime,
) -> WebhookOutcome:
    """Re-pide a Mercado Pago el recurso notificado y lo aplica. Nunca usa el cuerpo.

    Un tipo que no es de suscripciones, un id ausente o un recurso que no existe para esta
    cuenta (404) son un ack sin cambios. Un error transitorio de Mercado Pago sube (el
    router responde 503 y Mercado Pago reintenta). Las llamadas van antes de tocar la base.
    """
    if not data_id or topic is None:
        return WebhookOutcome(applied=False)
    payment: AuthorizedPayment | None = None
    try:
        if topic in _PREAPPROVAL_TOPICS:
            preapproval = await client.get_preapproval(data_id)
        elif topic in _AUTHORIZED_PAYMENT_TOPICS:
            payment = await client.get_authorized_payment(data_id)
            if payment is None:
                return WebhookOutcome(applied=False)
            preapproval = await client.get_preapproval(payment.preapproval_id)
        else:
            return WebhookOutcome(applied=False)
    except MercadoPagoNotFoundError:
        return WebhookOutcome(applied=False)
    subscription = await apply_preapproval(
        session, preapproval, settings=settings, now=now, payment=payment
    )
    return WebhookOutcome(applied=subscription is not None)


def _shown_subscription(subscriptions: list[Subscription]) -> Subscription | None:
    """La más reciente que no es ``pending``; si no hay, la ``pending`` más reciente."""
    for sub in subscriptions:
        if sub.status is not SubscriptionStatus.PENDING:
            return sub
    return subscriptions[0] if subscriptions else None


def _percent(used: float, limit: float) -> int:
    """El uso en porcentaje, para abajo: 100 dice que se llegó al tope, no que falta poco."""
    return max(0, min(100, math.floor(used * 100 / limit))) if limit > 0 else 0


async def _chat_percent(
    session: AsyncSession, *, user_id: UUID, limits: PlanLimits, now: datetime
) -> int:
    """El uso del chat de hoy en porcentaje del tope del plan (de 0 a 100).

    Lee el uso sin el lock del tope: no espera a un turno en curso (es una vista).
    """
    store = LlmUsageStore(session)
    day = usage_day(now)
    if limits.chat_cost_limit_usd is None:
        tokens = await store.tokens_on(user_id=user_id, day=day)
        return _percent(tokens, limits.chat_token_limit)
    spend = await store.spend_on(user_id=user_id, day=day)
    return max(
        _percent(spend.cost_micros, limits.chat_cost_limit_usd * MICROS_PER_USD),
        _percent(spend.unpriced_tokens, limits.chat_token_limit),
    )


def _premium_usage(settings: Settings) -> BillingPremiumUsageOut:
    """Cuánto más trae Premium: el chat como múltiplo del tope gratuito (por plata o, si la
    gratuita o Premium no tienen tope en plata, por tokens) y la voz en minutos."""
    free = plan_limits(Plan.FREE, settings)
    premium = plan_limits(Plan.PREMIUM, settings)
    if free.chat_cost_limit_usd is not None and premium.chat_cost_limit_usd is not None:
        multiplier = premium.chat_cost_limit_usd / free.chat_cost_limit_usd
    else:
        multiplier = premium.chat_token_limit / free.chat_token_limit
    return BillingPremiumUsageOut(
        chat_multiplier=max(1, round(multiplier)),
        voice_minutes_limit=premium.voice_audio_seconds // 60,
    )


async def billing_overview(
    session: AsyncSession,
    *,
    user_id: UUID,
    store: TokenStore,
    settings: Settings,
    now: datetime,
) -> BillingMeOut:
    """El plan, la suscripción y el uso de hoy. No le habla a Mercado Pago."""
    # La columna, no ``session.get``: después de un ``/sync`` el objeto del identity map
    # podría no tener el ``premium_until`` que dejó el UPDATE.
    premium_until = await session.scalar(select(User.premium_until).where(User.id == user_id))
    plan = effective_plan(premium_until, now)
    limits = plan_limits(plan, settings)
    rows = await session.scalars(
        select(Subscription)
        .where(Subscription.user_id == user_id)
        .order_by(Subscription.created_at.desc())
        .execution_options(populate_existing=True)
    )
    shown = _shown_subscription(list(rows))
    voice_limit = limits.voice_audio_seconds // 60
    audio_seconds = await stt_seconds_used(store, user_id=str(user_id), now=now)
    speech_chars = await speech_chars_used(store, user_id=str(user_id), now=now)
    return BillingMeOut(
        plan=plan,
        premium_until=premium_until if plan is Plan.PREMIUM else None,
        billing_enabled=settings.billing_enabled,
        price_ars=settings.billing_premium_price_ars,
        subscription=(
            BillingSubscriptionOut(
                status=shown.status,
                next_payment_date=shown.next_payment_date,
                cancelled=shown.status is SubscriptionStatus.CANCELLED,
            )
            if shown is not None
            else None
        ),
        usage=BillingUsageOut(
            chat_percent=await _chat_percent(session, user_id=user_id, limits=limits, now=now),
            # La voz tiene dos topes, lo que se dicta y lo que se escucha: manda el más usado.
            voice_percent=max(
                _percent(audio_seconds, limits.voice_audio_seconds),
                _percent(speech_chars, limits.voice_speech_chars),
            ),
            voice_minutes_used=min(math.ceil(audio_seconds / 60), voice_limit),
            voice_minutes_limit=voice_limit,
        ),
        premium_usage=_premium_usage(settings),
    )


async def set_premium_until(
    session: AsyncSession,
    *,
    admin_id: UUID,
    email: str,
    premium_until: datetime | None,
) -> User | None:
    """El otorgamiento manual: fija ``premium_until`` de la cuenta del mail. ``None`` si no
    hay cuenta. NO commitea.

    Deja cada intento en ``admin_audit``, nunca con el mail: ``user.plan.set`` con el id
    opaco de la cuenta, o ``user.plan.not_found`` sin destino. Pisa el valor (puede acortarlo
    o sacarlo, a diferencia de una suscripción); si la cuenta tiene una suscripción con
    cobros, el próximo cobro lo vuelve a extender.
    """
    user = await session.scalar(
        select(User).where(User.email == email.strip().lower()).with_for_update()
    )
    if user is None:
        session.add(AdminAudit(admin_id=admin_id, action="user.plan.not_found", target_type="user"))
        return None
    user.premium_until = premium_until
    session.add(
        AdminAudit(
            admin_id=admin_id,
            action="user.plan.set",
            target_type="user",
            target_id=user.id,
            meta={"premium_until": premium_until.isoformat() if premium_until else None},
        )
    )
    return user
