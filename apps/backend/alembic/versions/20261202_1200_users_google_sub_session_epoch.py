"""users.google_sub y users.session_epoch - ingreso con Google y corte de sesiones (ADR-032).

GATE (regla #1): toca ``users`` (tabla SENSIBLE, no sagrada). Agrega dos columnas sin
backfill:

- ``google_sub`` (``String(255)``, nullable, único): el ``sub`` del ID token de Google
  (ADR-032 D2). Las filas existentes quedan en NULL; el único de Postgres admite varios
  NULL, así que no choca.
- ``session_epoch`` (``Integer`` NOT NULL, ``server_default=0``): la época de sesión
  (ADR-032 D5). Las filas existentes arrancan en 0, que es la época que se asume para los
  tokens emitidos antes del deploy (no traen el claim ``sep``).

El downgrade es simétrico: dropea el único y las dos columnas. Se pierden los vínculos con
Google: esas cuentas quedan sin forma de entrar hasta restablecerles la contraseña.

Revision ID: 9d2f6b1e8a47
Revises: 3c8e51d0a7b2
Create Date: 2026-12-02 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "9d2f6b1e8a47"
down_revision: str | None = "3c8e51d0a7b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("google_sub", sa.String(length=255), nullable=True))
    op.create_unique_constraint(op.f("uq_users_google_sub"), "users", ["google_sub"])
    # server_default=0 se mantiene en la DB, igual que is_admin y time_zone: las filas
    # existentes y los inserts crudos quedan en la época 0.
    op.add_column(
        "users",
        sa.Column(
            "session_epoch",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
    )


def downgrade() -> None:
    # Simétrico: dropea SOLO lo que esta migración creó.
    op.drop_column("users", "session_epoch")
    op.drop_constraint(op.f("uq_users_google_sub"), "users", type_="unique")
    op.drop_column("users", "google_sub")
