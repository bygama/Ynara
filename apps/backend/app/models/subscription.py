"""Modelo SQLAlchemy de las suscripciones a Premium: ``subscriptions`` (ADR-043).

Tabla **OPERATIVA**, no sagrada (regla #3). Una fila por intento de suscripción con un
proveedor de cobro (hoy Mercado Pago). El ``id`` es también el ``external_reference`` que
viaja a Mercado Pago: un id opaco, nunca el ``user_id`` ni el mail.

Sin mail, sin monto (el precio es config: ``BILLING_PREMIUM_PRICE_ARS``) y sin datos de
tarjeta: la tarjeta la carga la persona en el checkout de Mercado Pago y Ynara nunca la ve.
Lo que habilita Premium es ``users.premium_until``; esta tabla solo lleva el estado que
informa el proveedor (``app/services/billing.py::apply_preapproval``).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, Enum, ForeignKey, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.enums import SubscriptionProvider, SubscriptionStatus, enum_values
from app.models.base import Base, TimestampMixin, UUIDPKMixin

if TYPE_CHECKING:
    from app.models.user import User

__all__ = ["PROVIDER_ID_MAX_LENGTH", "Subscription"]

# Largo máximo del id del preapproval de Mercado Pago (hoy son 32 caracteres hex).
PROVIDER_ID_MAX_LENGTH = 64


class Subscription(UUIDPKMixin, TimestampMixin, Base):
    """Una suscripción a Premium de un usuario con un proveedor de cobro."""

    __tablename__ = "subscriptions"
    # ``created_at`` vuelve con el INSERT (RETURNING): el checkout lo compara para reusar una
    # ``pending`` reciente y una carga diferida en async no se puede.
    __mapper_args__ = {"eager_defaults": True}  # noqa: RUF012

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    provider: Mapped[SubscriptionProvider] = mapped_column(
        Enum(
            SubscriptionProvider,
            name="subscription_provider_enum",
            native_enum=True,
            values_callable=enum_values,
            create_type=False,
        ),
        nullable=False,
        default=SubscriptionProvider.MERCADOPAGO,
    )
    # El id del preapproval en Mercado Pago. NULL entre el INSERT de la fila y la respuesta
    # del proveedor (si la creación falla, la fila queda ``cancelled`` sin id).
    provider_id: Mapped[str | None] = mapped_column(
        String(PROVIDER_ID_MAX_LENGTH), nullable=True, unique=True
    )
    status: Mapped[SubscriptionStatus] = mapped_column(
        Enum(
            SubscriptionStatus,
            name="subscription_status_enum",
            native_enum=True,
            values_callable=enum_values,
            create_type=False,
        ),
        nullable=False,
        default=SubscriptionStatus.PENDING,
    )
    next_payment_date: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped[User] = relationship(back_populates="subscriptions")
