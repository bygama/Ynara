"""conversation_turns.actions - lo que hicieron las tools de un turno del modelo.

GATE (regla #1): toca ``conversation_turns`` (tabla OPERATIVA, no sagrada). Agrega
``actions`` (``JSONB``, nullable): en el turno del modelo, la lista de ``TurnAction``
(nombre de la tool, estado, id opaco, efecto) que vuelve al historial del modelo para
que el turno siguiente sepa qué se ejecutó. Sin contenido del usuario, por eso va en
claro. Sin ``server_default`` ni backfill: los turnos existentes quedan en NULL (se
leen como «sin acciones») y la tabla es un buffer que se purga al consolidar.

El downgrade dropea la columna y con ella el registro de acciones de los turnos que
todavía no se purgaron; el texto de los turnos queda.

Revision ID: 578dd95153b7
Revises: 9d2f6b1e8a47
Create Date: 2026-12-08 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "578dd95153b7"
down_revision: str | None = "9d2f6b1e8a47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo de la tabla: si espera a una transacción larga, los
    # turnos del chat se encolan detrás. Mejor que el deploy falle a los 5 s y se reintente.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "conversation_turns",
        sa.Column("actions", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("conversation_turns", "actions")
