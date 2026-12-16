"""device_tokens: claves de Web Push (p256dh, auth) y token de hasta 2048 caracteres.

GATE (regla #1): migración Alembic para los avisos por Web Push (ADR-042). Toca solo la
tabla **OPERATIVA** ``device_tokens`` (no sagrada):

- ``p256dh`` (``VARCHAR(128)``, nullable): la clave pública P-256 del navegador, en
  base64url.
- ``auth`` (``VARCHAR(64)``, nullable): el secreto de 16 bytes de la suscripción, en
  base64url.
- ``token`` pasa de ``VARCHAR(512)`` a ``VARCHAR(2048)``: el endpoint de una suscripción
  de WNS (Edge en Windows) puede pasar los 512 caracteres.

Nullable a propósito: los tokens de mobile (``ios``/``android``) no tienen claves, y las
filas que ya existen quedan con ``NULL`` sin backfill. El enum ``device_platform_enum`` ya
trae ``web`` desde ``b2c3d4e5f6a7``, así que no hace falta ``ALTER TYPE ... ADD VALUE``.

Agregar columnas nullable sin default y agrandar un ``VARCHAR`` son cambios de catálogo
(Postgres no reescribe la tabla ni reconstruye el índice único de ``token``; 2048
caracteres ASCII entran en una entrada de btree).

El downgrade es **con pérdida**: borra las filas con un ``token`` de más de 512
caracteres (si no, el ``ALTER`` a ``VARCHAR(512)`` falla), vuelve el tope a 512 y dropea
las claves. Las suscripciones web dejan de servir hasta que el navegador se vuelva a
suscribir.

Revision ID: 4e8a2c6f1d90
Revises: 7c1e4a9d2b36
Create Date: 2026-12-16 12:00:00.000000

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "4e8a2c6f1d90"
down_revision: str | None = "7c1e4a9d2b36"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # El ALTER toma un lock exclusivo breve: mejor fallar a los 5 s y reintentar el deploy
    # que dejar el registro de dispositivos esperando detrás de una transacción larga.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("device_tokens", sa.Column("p256dh", sa.String(length=128), nullable=True))
    op.add_column("device_tokens", sa.Column("auth", sa.String(length=64), nullable=True))
    op.alter_column(
        "device_tokens",
        "token",
        existing_type=sa.String(length=512),
        type_=sa.String(length=2048),
        existing_nullable=False,
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Un token de más de 512 no entra en la columna vieja: esas suscripciones se pierden.
    op.execute("DELETE FROM device_tokens WHERE length(token) > 512")
    op.alter_column(
        "device_tokens",
        "token",
        existing_type=sa.String(length=2048),
        type_=sa.String(length=512),
        existing_nullable=False,
    )
    op.drop_column("device_tokens", "auth")
    op.drop_column("device_tokens", "p256dh")
