"""llm_usage_daily: caché y costo - el desglose de la caché y el costo estimado del día.

GATE (regla #1): toca ``llm_usage_daily`` (tabla OPERATIVA, no sagrada). Agrega tres
contadores ``BIGINT NOT NULL DEFAULT 0`` con su ``CHECK (>= 0)``:

- ``cache_read_tokens`` / ``cache_write_tokens``: la parte de ``prompt_tokens`` que se
  leyó o se escribió en la caché del proveedor.
- ``cost_micros``: el costo estimado en micro-USD (``app/llm/pricing.py``), que lee el
  tope diario en plata (``CHAT_DAILY_COST_LIMIT_USD``).

Sin backfill: las filas existentes quedan en 0 (no se sabe cuánto fue caché) y el tope de
ese día se mide con lo que sume desde el deploy. Las filas son de a lo sumo unos días: no
hace falta recalcular.

El downgrade dropea los checks y las columnas: se pierden el desglose y el costo; los
tokens quedan.

Revision ID: bb44673115da
Revises: 578dd95153b7
Create Date: 2026-12-08 13:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "bb44673115da"
down_revision: str | None = "578dd95153b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "llm_usage_daily"
_COLUMNS = ("cache_read_tokens", "cache_write_tokens", "cost_micros")


def upgrade() -> None:
    # El ALTER toma un lock exclusivo de la tabla: si espera a una transacción larga, los
    # turnos del chat (que suman su uso acá) se encolan detrás. Mejor que el deploy falle
    # a los 5 s y se reintente.
    op.execute("SET LOCAL lock_timeout = '5s'")
    for column in _COLUMNS:
        op.add_column(
            _TABLE,
            sa.Column(column, sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        )
        op.create_check_constraint(
            op.f(f"ck_{_TABLE}_{column}_non_negative"), _TABLE, f"{column} >= 0"
        )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for column in reversed(_COLUMNS):
        op.drop_constraint(op.f(f"ck_{_TABLE}_{column}_non_negative"), _TABLE, type_="check")
        op.drop_column(_TABLE, column)
