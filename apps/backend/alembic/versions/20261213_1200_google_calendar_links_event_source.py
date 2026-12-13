"""google_calendar_links y calendar_events.source/external_id - Google Calendar de solo lectura.

GATE (regla #1): migración Alembic aprobada por el dueño para la entrega del 18/12
(ADR-041). Toca solo tablas **OPERATIVAS** (no sagradas):

- Tabla nueva ``google_calendar_links`` (1:1 con ``users``: ``user_id`` PK y FK con
  ``ON DELETE CASCADE``) con el refresh token cifrado por usuario (``refresh_token_enc``
  BYTEA), el estado de la conexión (``google_calendar_link_status_enum``:
  ``connected``/``revoked``/``error``), ``last_synced_at``, ``last_error`` (un código, nunca
  un texto de Google) y ``connected_at``.
- ``calendar_events.source`` (``event_source_enum`` ``ynara``/``google``) NOT NULL con
  ``server_default 'ynara'`` (las filas existentes quedan en ``ynara``, sin backfill) y
  ``calendar_events.external_id`` (id del evento en Google, nullable).
- Índice único parcial ``uq_calendar_events_user_external_google`` sobre
  ``(user_id, external_id) WHERE source = 'google'``: el upsert de la sincronización.

El downgrade dropea el índice, las dos columnas, la tabla y los dos enums. **Con pérdida**:
se pierde la conexión con Google y se borran los eventos importados (``source = 'google'``)
antes de quitar la columna, para que no queden como eventos propios editables.

Revision ID: 7c1e4a9d2b36
Revises: 2950c62ccf51
Create Date: 2026-12-13 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7c1e4a9d2b36"
down_revision: str | None = "2950c62ccf51"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = "uq_calendar_events_user_external_google"


def upgrade() -> None:
    # El ALTER de calendar_events toma un lock exclusivo: mejor que el deploy falle a los
    # 5 s y se reintente a que Hoy y Agenda queden esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    bind = op.get_bind()

    # Tipos enum nativos creados explícitamente; create_type=False en las columnas evita el
    # doble-create (mismo patrón que task_priority_enum).
    postgresql.ENUM("ynara", "google", name="event_source_enum", create_type=False).create(
        bind, checkfirst=True
    )
    postgresql.ENUM(
        "connected",
        "revoked",
        "error",
        name="google_calendar_link_status_enum",
        create_type=False,
    ).create(bind, checkfirst=True)

    op.create_table(
        "google_calendar_links",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("refresh_token_enc", sa.LargeBinary(), nullable=False),
        sa.Column(
            "status",
            postgresql.ENUM(
                "connected",
                "revoked",
                "error",
                name="google_calendar_link_status_enum",
                create_type=False,
            ),
            nullable=False,
        ),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(), nullable=True),
        sa.Column("connected_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_google_calendar_links_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_google_calendar_links")),
    )

    op.add_column(
        "calendar_events",
        sa.Column(
            "source",
            postgresql.ENUM("ynara", "google", name="event_source_enum", create_type=False),
            nullable=False,
            server_default="ynara",
        ),
    )
    op.add_column("calendar_events", sa.Column("external_id", sa.String(), nullable=True))
    op.create_index(
        _INDEX,
        "calendar_events",
        ["user_id", "external_id"],
        unique=True,
        postgresql_where=sa.text("source = 'google'"),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")

    op.drop_index(_INDEX, table_name="calendar_events")
    # Los importados no pueden quedar como eventos propios (editables) al perder la columna.
    op.execute("DELETE FROM calendar_events WHERE source = 'google'")
    op.drop_column("calendar_events", "external_id")
    op.drop_column("calendar_events", "source")
    op.drop_table("google_calendar_links")
    op.execute("DROP TYPE IF EXISTS google_calendar_link_status_enum")
    op.execute("DROP TYPE IF EXISTS event_source_enum")
