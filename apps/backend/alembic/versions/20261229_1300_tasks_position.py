"""tasks.position: el orden que la persona les da a mano a sus pendientes.

GATE (regla #1): toca solo la tabla **OPERATIVA** ``tasks`` (no sagrada). Aditiva:

- ``position`` (``INTEGER``, nullable, sin default): el lugar en la lista, desde 0. Lo escribe
  ``POST /v1/tasks/reorder``. ``NULL`` es una tarea que nadie movió: va después de las
  ordenadas, por horario, como siempre.

Sin backfill: mientras la persona no reordene, la lista sale igual que antes. No es única a
propósito: son lugares relativos y un empate lo resuelven el horario y el ``id``.

El downgrade es **con pérdida**: se pierde el orden a mano (las tareas quedan).

Revision ID: c81f5a2d6e47
Revises: a4c7e1f93b26
Create Date: 2026-12-29 13:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c81f5a2d6e47"
down_revision: str | None = "a4c7e1f93b26"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo breve: mejor fallar a los 5 s y reintentar que dejar el
    # Hoy de todos esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("tasks", sa.Column("position", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("tasks", "position")
