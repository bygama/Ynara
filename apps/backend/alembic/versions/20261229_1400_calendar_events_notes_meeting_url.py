"""calendar_events.notes y meeting_url: notas y enlace de la reunión de un evento.

GATE (regla #1): toca solo la tabla **OPERATIVA** ``calendar_events`` (no sagrada). Aditiva:

- ``notes`` (``TEXT``, nullable): notas de la persona sobre el evento.
- ``meeting_url`` (``VARCHAR(2048)``, nullable): el enlace de la reunión. La API solo acepta
  ``http`` y ``https``.

Las dos son de los eventos creados en Ynara: la importación de Google Calendar no las trae
(ADR-041) y quedan en ``NULL``. Sin default ni backfill.

El downgrade es **con pérdida**: se pierden las notas y los enlaces (los eventos quedan).

Revision ID: e39b7d4c1a58
Revises: c81f5a2d6e47
Create Date: 2026-12-29 14:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e39b7d4c1a58"
down_revision: str | None = "c81f5a2d6e47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo breve: mejor fallar a los 5 s y reintentar que dejar la
    # agenda de todos esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("calendar_events", sa.Column("notes", sa.Text(), nullable=True))
    op.add_column("calendar_events", sa.Column("meeting_url", sa.String(2048), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("calendar_events", "meeting_url")
    op.drop_column("calendar_events", "notes")
