"""llm_usage_daily - tokens del modelo por usuario, día y modelo (tope diario del chat).

Tabla OPERATIVA (no sagrada, regla #3): no toca ninguna tabla existente ni ningún enum.
La escribe ``ChatService.run_turn`` (un upsert que suma) y la leen el tope diario de
``/v1/chat`` y ``/v1/chat/stream`` y ``GET /v1/admin/usage``.

Crea la tabla con PK compuesta ``(user_id, day, model)``, FK a ``users`` con
``ON DELETE CASCADE``, un ``CHECK (>= 0)`` en cada contador y un índice en ``day`` (el
rango del admin, cross-user). Sin
backfill: el uso empieza a contarse desde el deploy. El downgrade dropea índice y tabla
(con pérdida del uso registrado; ninguna otra tabla depende de ella).

Revision ID: 3c8e51d0a7b2
Revises: c4e8a1f2b9d3
Create Date: 2026-11-30 13:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "3c8e51d0a7b2"
down_revision: str | None = "c4e8a1f2b9d3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "llm_usage_daily",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("model", sa.String(length=200), nullable=False),
        sa.Column("prompt_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("completion_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("calls", sa.Integer(), server_default="0", nullable=False),
        sa.Column("unknown_calls", sa.Integer(), server_default="0", nullable=False),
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
            name=op.f("fk_llm_usage_daily_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "day", "model", name=op.f("pk_llm_usage_daily")),
        sa.CheckConstraint(
            "prompt_tokens >= 0", name=op.f("ck_llm_usage_daily_prompt_tokens_non_negative")
        ),
        sa.CheckConstraint(
            "completion_tokens >= 0", name=op.f("ck_llm_usage_daily_completion_tokens_non_negative")
        ),
        sa.CheckConstraint("calls >= 0", name=op.f("ck_llm_usage_daily_calls_non_negative")),
        sa.CheckConstraint(
            "unknown_calls >= 0", name=op.f("ck_llm_usage_daily_unknown_calls_non_negative")
        ),
    )
    op.create_index(
        op.f("ix_llm_usage_daily_day"),
        "llm_usage_daily",
        ["day"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_llm_usage_daily_day"), table_name="llm_usage_daily")
    op.drop_table("llm_usage_daily")
