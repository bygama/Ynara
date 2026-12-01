"""Modelo SQLAlchemy del uso del modelo por usuario y por día: ``llm_usage_daily``.

Tabla **OPERATIVA**, no sagrada (regla #3): una fila por usuario, día y modelo con los
tokens que informó el proveedor en los turnos de chat de ese día. La escribe
``ChatService.run_turn`` (un upsert que suma, ``app/services/usage.py``), la lee el
tope diario de ``/v1/chat`` y ``/v1/chat/stream`` antes de llamar al modelo, y el panel
admin (``GET /v1/admin/usage``).

``day`` es la fecha en ``APP_TIMEZONE`` (fija para todos, no la del usuario: un huso
editable dejaría correr el corte del tope). ``unknown_calls`` cuenta las llamadas que
respondieron sin informar el uso: están en ``calls`` pero no suman tokens (desconocido,
no cero).

Privacidad (regla #4): solo contadores y el id del modelo, nunca texto.
"""

from __future__ import annotations

import uuid
from datetime import date

from sqlalchemy import BigInteger, CheckConstraint, Date, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin

__all__ = ["MODEL_NAME_MAX_LENGTH", "LlmUsageDaily"]

# Largo máximo del id del modelo; uno más largo se recorta al guardarlo.
MODEL_NAME_MAX_LENGTH = 200


class LlmUsageDaily(TimestampMixin, Base):
    """Uso de un modelo por un usuario en un día (PK compuesta: usuario, día, modelo)."""

    __tablename__ = "llm_usage_daily"
    __table_args__ = (
        CheckConstraint("prompt_tokens >= 0", name="prompt_tokens_non_negative"),
        CheckConstraint("completion_tokens >= 0", name="completion_tokens_non_negative"),
        CheckConstraint("calls >= 0", name="calls_non_negative"),
        CheckConstraint("unknown_calls >= 0", name="unknown_calls_non_negative"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True, index=True)
    model: Mapped[str] = mapped_column(String(MODEL_NAME_MAX_LENGTH), primary_key=True)
    prompt_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    completion_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    calls: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    unknown_calls: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
