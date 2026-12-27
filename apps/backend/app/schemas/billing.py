"""Schemas del plan y el cobro (``/v1/billing/*`` y ``/v1/admin/users/plan``, ADR-043).

Mirror Zod en ``packages/shared-schemas`` (Pydantic es la fuente de verdad). Nada de montos
en USD ni tokens crudos: el uso del chat va en porcentaje y el de la voz en minutos. Sin el
mail del pagador ni datos de Mercado Pago más allá del estado de la suscripción.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import AwareDatetime, ConfigDict, EmailStr, Field

from app.enums import SubscriptionStatus
from app.schemas.base import YnaraBaseModel
from app.services.plans import Plan

# Los bodies se validan desde el JSON decodificado: sin ``strict`` para aceptar la fecha
# ISO como texto (mismo criterio que ``InviteCodeCreate``).
_LAX_INPUT = ConfigDict(strict=False, from_attributes=True, populate_by_name=True, extra="forbid")


class BillingSubscriptionOut(YnaraBaseModel):
    """La suscripción que muestra «Vos»: la más reciente que no es ``pending`` o, si es la
    única, la ``pending``."""

    status: SubscriptionStatus
    next_payment_date: datetime | None
    cancelled: bool


class BillingUsageOut(YnaraBaseModel):
    """El uso de hoy en porcentaje del tope del plan, para abajo (100 = se llegó): el chat,
    el mayor entre plata y tokens; la voz, el mayor entre el audio dictado y los caracteres
    hablados. Los minutos son solo los transcriptos, redondeados para arriba."""

    chat_percent: int = Field(ge=0, le=100)
    voice_percent: int = Field(ge=0, le=100)
    voice_minutes_used: int = Field(ge=0)
    voice_minutes_limit: int = Field(ge=0)


class BillingPremiumUsageOut(YnaraBaseModel):
    """Cuánto más uso trae Premium (para la oferta): el chat como múltiplo del tope gratuito,
    redondeado, y el tope de voz de Premium en minutos enteros. Siempre presente."""

    chat_multiplier: int = Field(ge=1)
    voice_minutes_limit: int = Field(ge=0)


class BillingMeOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/billing/me`` (y de ``POST /v1/billing/sync``)."""

    plan: Plan
    premium_until: datetime | None
    billing_enabled: bool
    price_ars: int
    subscription: BillingSubscriptionOut | None
    usage: BillingUsageOut
    premium_usage: BillingPremiumUsageOut


class CheckoutIn(YnaraBaseModel):
    """Body de ``POST /v1/billing/checkout``. Sin ``payer_email``, el mail de la cuenta.

    Tiene que ser el mail de la cuenta de Mercado Pago que va a pagar: si no coincide,
    Mercado Pago rechaza el pago.
    """

    model_config = _LAX_INPUT

    payer_email: EmailStr | None = None


class CheckoutOut(YnaraBaseModel):
    """El checkout alojado de Mercado Pago al que redirige la web."""

    init_point: str


class AdminPlanIn(YnaraBaseModel):
    """Body de ``PATCH /v1/admin/users/plan``: hasta cuándo tiene Premium la cuenta del mail.

    ``premium_until`` en ``null`` (o en el pasado) le saca el Premium otorgado.
    """

    model_config = _LAX_INPUT

    email: EmailStr
    premium_until: AwareDatetime | None


class AdminPlanOut(YnaraBaseModel):
    """El plan que quedó, sin el mail."""

    plan: Plan
    premium_until: datetime | None
