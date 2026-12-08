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

``cache_read_tokens`` / ``cache_write_tokens`` desglosan la parte de ``prompt_tokens`` que
se leyó o se escribió en la caché del proveedor. ``cost_micros`` es el costo estimado en
micro-USD con el precio del modelo al momento de sumar (``app/llm/pricing.py``); 0 para un
modelo sin precio, cuyo uso cuenta en tokens. Además de los turnos de chat, suman acá el
clasificador del modo, la consolidación de memoria y la pasada del agente.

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
        CheckConstraint("cache_read_tokens >= 0", name="cache_read_tokens_non_negative"),
        CheckConstraint("cache_write_tokens >= 0", name="cache_write_tokens_non_negative"),
        CheckConstraint("cost_micros >= 0", name="cost_micros_non_negative"),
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
    cache_read_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    cache_write_tokens: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    cost_micros: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
