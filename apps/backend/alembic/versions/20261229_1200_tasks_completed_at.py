"""tasks.completed_at: cuándo se completó una tarea.

GATE (regla #1): toca solo la tabla **OPERATIVA** ``tasks`` (no sagrada). Aditiva:

- ``completed_at`` (``TIMESTAMPTZ``, nullable, sin default): el instante en que pasó a
  ``done``. La usa «Cómo te fue hoy» (``GET /v1/recap``) para contar solo lo de hoy.

Sin backfill: de las tareas que ya estaban hechas no se sabe cuándo se hicieron
(``updated_at`` cambia con cualquier edición), así que quedan en ``NULL`` y no aparecen como
de hoy. Una API anterior sigue andando: no conoce la columna y no la escribe.

El downgrade es **con pérdida**: se pierde cuándo se completó cada tarea (su estado queda).

Revision ID: a4c7e1f93b26
Revises: 5d2c8b7e4f13
Create Date: 2026-12-29 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4c7e1f93b26"
down_revision: str | None = "5d2c8b7e4f13"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo breve: mejor fallar a los 5 s y reintentar que dejar el
    # Hoy de todos esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("tasks", sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("tasks", "completed_at")
