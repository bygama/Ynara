"""Modelo SQLAlchemy de la conexión con Google Calendar: ``google_calendar_links``.

Tabla **OPERATIVA**, no sagrada (regla #3). 1:1 con ``users`` (``user_id`` es PK y FK con
``ON DELETE CASCADE``). Guarda el refresh token cifrado por usuario (``app/core/crypto.py``,
``info`` propio ``ynara-google-calendar-v1:``) y el estado de la sincronización (ADR-041 D2).

No se guarda el access token (vive una hora: se pide uno nuevo en cada sincronización) ni
el mail ni el ``sub`` de la cuenta de Google. El refresh token nunca sale del backend.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import DateTime, Enum, ForeignKey, LargeBinary, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.enums import GoogleCalendarLinkStatus, enum_values
from app.models.base import Base, TimestampMixin

if TYPE_CHECKING:
    from app.models.user import User

__all__ = ["GoogleCalendarLink"]


class GoogleCalendarLink(TimestampMixin, Base):
    """La conexión de un usuario con su Google Calendar (a lo sumo una)."""

    __tablename__ = "google_calendar_links"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # AES-256-GCM por usuario: ``nonce || ciphertext || tag``.
    refresh_token_enc: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    status: Mapped[GoogleCalendarLinkStatus] = mapped_column(
        Enum(
            GoogleCalendarLinkStatus,
            name="google_calendar_link_status_enum",
            native_enum=True,
            values_callable=enum_values,
            create_type=False,
        ),
        nullable=False,
        default=GoogleCalendarLinkStatus.CONNECTED,
    )
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Un código (``invalid_grant``, ``google_unavailable``…), nunca un texto de Google.
    last_error: Mapped[str | None] = mapped_column(String, nullable=True)
    connected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    user: Mapped[User] = relationship(back_populates="google_calendar_link")
