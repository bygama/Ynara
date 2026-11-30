"""Modelo SQLAlchemy de los códigos de invitación de la beta cerrada.

Tabla OPERATIVA (no sagrada, regla #3): cada fila es un código que habilita registros
en ``POST /v1/auth/register`` mientras ``AUTH_INVITE_REQUIRED`` esté prendido. El
código tiene un cupo (``max_uses``) y lleva la cuenta de los registros que entraron
con él (``uses``). Darlo de baja es ``is_active=false``: la fila queda para el
historial de uso, no se borra.

El cupo lo garantiza la base, no la app: el registro consume con un único ``UPDATE``
condicional (``uses < max_uses``) dentro de la transacción del alta, y el ``CHECK``
``uses <= max_uses`` es el respaldo si algún día otro camino escribe la columna.

Privacidad (regla #4): el código funciona como una credencial de alta, así que no va a
logs ni a ``admin_audit.meta``.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.constants import INVITE_CODE_MAX_LENGTH
from app.models.base import Base, TimestampMixin, UUIDPKMixin


class InviteCode(UUIDPKMixin, TimestampMixin, Base):
    """Código de invitación con cupo, baja lógica y vencimiento opcional."""

    __tablename__ = "invite_codes"
    __table_args__ = (
        CheckConstraint("max_uses >= 1", name="max_uses_positive"),
        CheckConstraint("uses >= 0", name="uses_non_negative"),
        CheckConstraint("uses <= max_uses", name="uses_within_max"),
    )

    # Normalizado (sin espacios en los bordes y en mayúsculas) al crear y al consumir.
    code: Mapped[str] = mapped_column(String(INVITE_CODE_MAX_LENGTH), unique=True, nullable=False)
    max_uses: Mapped[int] = mapped_column(Integer, nullable=False)
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default=text("0"))
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
