"""invite_codes - tabla operativa de códigos de invitación de la beta cerrada.

Tabla OPERATIVA (no sagrada, regla #3): cada fila es un código que habilita registros en
``POST /v1/auth/register`` mientras ``AUTH_INVITE_REQUIRED`` esté prendido, con su cupo
(``max_uses``), los usos que lleva (``uses``), la baja lógica (``is_active``) y un
vencimiento opcional (``expires_at``).

Crea la tabla con el UNIQUE sobre ``code`` (lo usa el consumo, que busca por código) y
tres CHECK: ``max_uses >= 1``, ``uses >= 0`` y ``uses <= max_uses``. El último es el
respaldo en la base del cupo que el registro descuenta con un ``UPDATE`` condicional.
No toca ninguna otra tabla ni enum. El downgrade dropea la tabla (con ella se pierden
los códigos y su uso; los usuarios registrados quedan intactos).

Revision ID: c4e8a1f2b9d3
Revises: 6a5be12eb0fd
Create Date: 2026-11-30 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4e8a1f2b9d3"
down_revision: str | None = "6a5be12eb0fd"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "invite_codes",
        sa.Column("code", sa.String(length=32), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=False),
        sa.Column("uses", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.CheckConstraint("max_uses >= 1", name=op.f("ck_invite_codes_max_uses_positive")),
        sa.CheckConstraint("uses >= 0", name=op.f("ck_invite_codes_uses_non_negative")),
        sa.CheckConstraint("uses <= max_uses", name=op.f("ck_invite_codes_uses_within_max")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invite_codes")),
        sa.UniqueConstraint("code", name=op.f("uq_invite_codes_code")),
    )


def downgrade() -> None:
    op.drop_table("invite_codes")
