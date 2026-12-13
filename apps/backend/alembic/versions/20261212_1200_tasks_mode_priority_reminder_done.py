"""tasks.mode/priority y reminder done - el diseño nuevo de Hoy (B3 y B4).

GATE (regla #1): toca ``tasks`` y ``reminders`` (tablas OPERATIVAS, no sagradas). Todo
aditivo:

- ``tasks.mode``: reusa ``mode_enum`` (ya existe, no se crea), nullable, sin default. El
  tinte por modo de Hoy; ``NULL`` es transversal.
- ``task_priority_enum`` (``normal``, ``alta``) nuevo y ``tasks.priority`` NOT NULL con
  ``server_default 'normal'``: las filas existentes quedan en ``normal`` sin backfill y una
  API anterior (que no conoce la columna) sigue insertando.
- ``reminder_status_enum`` suma ``done`` (la persona cerró el recordatorio desde Hoy).

``ALTER TYPE ... ADD VALUE`` corre dentro de la transacción de la migración: desde
Postgres 12 se puede, con la condición de no usar el valor nuevo en la misma transacción,
y acá no se usa.

El downgrade es CON PÉRDIDA: dropea ``tasks.priority``, ``task_priority_enum`` y
``tasks.mode``, y como Postgres no puede quitar un valor de un enum, pasa los ``done`` a
``cancelled`` y recrea ``reminder_status_enum`` sin ``done``. Se pierden la prioridad y el
modo de las tareas y la diferencia entre ``done`` y ``cancelled``.

Revision ID: 2950c62ccf51
Revises: bb44673115da
Create Date: 2026-12-12 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "2950c62ccf51"
down_revision: str | None = "bb44673115da"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo de la tabla: mejor que el deploy falle a los 5 s y se
    # reintente a que el Hoy de todos quede esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    bind = op.get_bind()

    op.add_column(
        "tasks",
        sa.Column(
            "mode",
            postgresql.ENUM(name="mode_enum", create_type=False),
            nullable=True,
        ),
    )

    # Tipo enum nativo creado explícitamente; create_type=False en la columna evita el
    # doble-create (mismo patrón que task_status_enum).
    postgresql.ENUM(
        "normal",
        "alta",
        name="task_priority_enum",
        create_type=False,
    ).create(bind, checkfirst=True)
    op.add_column(
        "tasks",
        sa.Column(
            "priority",
            postgresql.ENUM("normal", "alta", name="task_priority_enum", create_type=False),
            nullable=False,
            server_default="normal",
        ),
    )

    op.execute("ALTER TYPE reminder_status_enum ADD VALUE IF NOT EXISTS 'done'")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")

    # Postgres no quita valores de un enum: los ``done`` pasan a ``cancelled`` (tampoco se
    # despachan) y el tipo se recrea sin ``done``. El índice (status, remind_at) se
    # reconstruye solo con el ALTER COLUMN TYPE.
    op.execute("UPDATE reminders SET status = 'cancelled' WHERE status = 'done'")
    op.execute("ALTER TYPE reminder_status_enum RENAME TO reminder_status_enum_old")
    op.execute("CREATE TYPE reminder_status_enum AS ENUM ('pending', 'sent', 'cancelled')")
    op.execute(
        "ALTER TABLE reminders ALTER COLUMN status TYPE reminder_status_enum "
        "USING status::text::reminder_status_enum"
    )
    op.execute("DROP TYPE reminder_status_enum_old")

    op.drop_column("tasks", "priority")
    op.execute("DROP TYPE IF EXISTS task_priority_enum")
    op.drop_column("tasks", "mode")
