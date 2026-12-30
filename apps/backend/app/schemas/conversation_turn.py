"""Schemas Pydantic para ``conversation_turns`` (tabla OPERATIVA).

Para el caller, ``content`` viaja en **plaintext** (lo cifra el store
``ConversationTurnStore`` antes de persistir; lo descifra al leer). En la DB vive
cifrado en ``BYTEA`` (AES-256-GCM per-user, regla #4). Mirror del modelo
``app/models/conversation_turn.py``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from app.enums import TurnRole
from app.schemas.base import YnaraBaseModel

# Tope defensivo del largo de un turno: el ``text`` del chat ya está acotado a
# 4000 chars (``ChatHttpRequest``); la respuesta del modelo puede ser más larga.
# Un cap holgado evita persistir blobs absurdos sin recortar contenido legítimo.
_MAX_TURN_CHARS = 32_768


class TurnAction(YnaraBaseModel):
    """Lo que hizo una tool en un turno del modelo, sin contenido del usuario.

    Se guarda en ``conversation_turns.actions`` (JSONB en claro) y vuelve al historial
    del modelo, para que el turno siguiente sepa qué se ejecutó de verdad. Lleva solo
    el nombre de la tool, cómo terminó, el id opaco de la fila y el efecto: ni títulos
    ni horarios (agenda y texto son contenido del usuario, regla #4a). El texto de la
    respuesta, que va cifrado al lado, ya nombra la cosa en palabras.

    - ``status``: ``ok``; ``error`` (con su ``code``); ``confirmation_required``
      (un borrado o un cambio sin confirmar, o algo parecido a lo que ya hay: no tuvo
      efecto); ``not_wired``.
    - ``effect``: ``created`` / ``changed`` / ``unchanged`` / ``deleted``, o ``None``.
    """

    name: str = Field(min_length=1, max_length=64)
    status: Literal["ok", "error", "confirmation_required", "not_wired"]
    code: str | None = Field(default=None, max_length=64)
    id: str | None = Field(default=None, max_length=64)
    effect: Literal["created", "changed", "unchanged", "deleted"] | None = None


class ConversationTurnCreate(YnaraBaseModel):
    """Payload para persistir un turno. El store cifra ``content`` antes del INSERT.

    ``actions`` va solo en el turno del modelo que llamó tools con efecto; ``None`` si no.
    """

    session_id: UUID
    role: TurnRole
    content: str = Field(min_length=1, max_length=_MAX_TURN_CHARS)
    seq: int = Field(ge=0)
    actions: list[TurnAction] | None = None


class ConversationTurnOut(YnaraBaseModel):
    """Respuesta con ``content`` descifrado.

    PRECONDICIÓN DEL WRAPPER: ``ConversationTurnStore`` debe pasar ``content`` ya
    descifrado como ``str``. ``YnaraBaseModel.strict=True`` rechaza el ``BYTEA``
    crudo (defensa en profundidad).
    """

    id: UUID
    user_id: UUID
    session_id: UUID
    role: TurnRole
    content: str
    seq: int
    actions: list[TurnAction] | None = None
    created_at: datetime
    updated_at: datetime
