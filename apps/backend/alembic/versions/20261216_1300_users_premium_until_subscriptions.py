"""users.premium_until y tabla subscriptions - planes y cobro con Mercado Pago.

GATE (regla #1): migración Alembic confirmada por el dueño (ADR-043, 2026-12-16). Toca
solo tablas **OPERATIVAS** (no sagradas):

- ``users.premium_until`` (``TIMESTAMPTZ``, nullable, sin default): hasta cuándo la cuenta
  tiene Premium. Las filas existentes quedan en ``NULL`` (plan gratuito), sin backfill.
- Tabla nueva ``subscriptions``: ``id`` (UUID, también el ``external_reference`` opaco que
  va a Mercado Pago), ``user_id`` (FK a ``users`` con ``ON DELETE CASCADE``, indexado),
  ``provider`` (``subscription_provider_enum``: ``mercadopago``), ``provider_id`` (el id
  del preapproval, ``VARCHAR(64)`` UNIQUE nullable), ``status``
  (``subscription_status_enum``: ``pending``/``authorized``/``paused``/``cancelled``),
  ``next_payment_date``, ``cancelled_at`` y los timestamps. Sin mail, sin monto y sin
  datos de tarjeta.

Agregar una columna nullable sin default es un cambio de catálogo (Postgres no reescribe
``users``); el lock exclusivo es breve.

El downgrade dropea la tabla, los dos enums y la columna. **Con pérdida**: se pierden las
suscripciones registradas y los Premium otorgados (las suscripciones siguen vivas en
Mercado Pago: hay que cancelarlas allá antes de bajar).

Revision ID: 9b3f5d2a7c41
Revises: 4e8a2c6f1d90
Create Date: 2026-12-16 13:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "9b3f5d2a7c41"
down_revision: str | None = "4e8a2c6f1d90"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PROVIDER_ENUM = postgresql.ENUM("mercadopago", name="subscription_provider_enum", create_type=False)
_STATUS_ENUM = postgresql.ENUM(
    "pending",
    "authorized",
    "paused",
    "cancelled",
    name="subscription_status_enum",
    create_type=False,
)


def upgrade() -> None:
    # El ALTER de users toma un lock exclusivo: mejor que el deploy falle a los 5 s y se
    # reintente a que el login quede esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    bind = op.get_bind()

    # Tipos enum nativos creados explícitamente; create_type=False en las columnas evita el
    # doble-create (mismo patrón que task_priority_enum).
    _PROVIDER_ENUM.create(bind, checkfirst=True)
    _STATUS_ENUM.create(bind, checkfirst=True)

    op.add_column("users", sa.Column("premium_until", sa.DateTime(timezone=True), nullable=True))

    op.create_table(
        "subscriptions",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("provider", _PROVIDER_ENUM, nullable=False),
        sa.Column("provider_id", sa.String(length=64), nullable=True),
        sa.Column("status", _STATUS_ENUM, nullable=False),
        sa.Column("next_payment_date", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_subscriptions_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_subscriptions")),
        sa.UniqueConstraint("provider_id", name=op.f("uq_subscriptions_provider_id")),
    )
    op.create_index(
        op.f("ix_subscriptions_user_id"),
        "subscriptions",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")

    op.drop_index(op.f("ix_subscriptions_user_id"), table_name="subscriptions")
    op.drop_table("subscriptions")
    op.execute("DROP TYPE IF EXISTS subscription_status_enum")
    op.execute("DROP TYPE IF EXISTS subscription_provider_enum")
    op.drop_column("users", "premium_until")
