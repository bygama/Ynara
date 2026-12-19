"""reminders: recordatorios que se repiten (recurrence, recurrence_start, series_id).

GATE (regla #1): migración Alembic para los recordatorios que se repiten (ADR-042 D4b). Toca
solo la tabla **OPERATIVA** ``reminders`` (no sagrada):

- ``recurrence`` (``VARCHAR(200)``, nullable): la regla (``RRULE:FREQ=DAILY``) en la fila de
  la serie, cuyo ``remind_at`` es la próxima fecha.
- ``recurrence_start`` (``TIMESTAMP`` sin huso, nullable): la primera fecha pedida, según el
  reloj de la persona. De ahí salen todas las demás.
- ``series_id`` (``UUID``, nullable, FK a ``reminders.id`` con ``ON DELETE CASCADE``): en la
  fila de un día ya despachado, la serie de la que salió. Con índice, por el borrado en
  cascada y la limpieza de los días viejos.

Nullable y sin backfill: los recordatorios que ya existen avisan una sola vez, como siempre.

El downgrade es **con pérdida**: una serie queda como un recordatorio único en su próxima
fecha, y los días ya despachados como recordatorios sueltos.

Revision ID: 5d2c8b7e4f13
Revises: 9b3f5d2a7c41
Create Date: 2026-12-19 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5d2c8b7e4f13"
down_revision: str | None = "9b3f5d2a7c41"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo breve: mejor fallar a los 5 s y reintentar que dejar
    # los recordatorios esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("reminders", sa.Column("recurrence", sa.String(length=200), nullable=True))
    op.add_column(
        "reminders",
        sa.Column("recurrence_start", sa.DateTime(timezone=False), nullable=True),
    )
    op.add_column(
        "reminders", sa.Column("series_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.create_foreign_key(
        "fk_reminders_series_id_reminders",
        "reminders",
        "reminders",
        ["series_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index("ix_reminders_series_id", "reminders", ["series_id"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_index("ix_reminders_series_id", table_name="reminders")
    op.drop_constraint("fk_reminders_series_id_reminders", "reminders", type_="foreignkey")
    op.drop_column("reminders", "series_id")
    op.drop_column("reminders", "recurrence_start")
    op.drop_column("reminders", "recurrence")
