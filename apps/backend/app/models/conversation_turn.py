"""Modelo SQLAlchemy de turno de conversación: ``conversation_turns``.

Tabla **OPERATIVA**, no sagrada (regla #3): es un buffer transitorio de los
turnos crudos (user/modelo) de una sesión, la **fuente** que el worker episódico
(``consolidate_session``) lee al cerrar la sesión para resumir y persistir en
``episodic_memory`` (sagrada). Una vez consolidados, los turnos se **purgan**
(``ConversationTurnStore.purge_session``): no son almacenamiento de largo plazo. Los de
una sesión que no se consolidó los borra el job ``purge_stale_turns``
(``app/workflows/turn_retention.py``) 8 días después de su ``ended_at``.

Append-only en el contenido: un turno se inserta una vez y su ``content`` nunca se
edita (se consolida y se purga). ``updated_at`` (heredado del ``TimestampMixin``) nace
igual a ``created_at`` y es la marca de idempotencia de la consolidación semántica: el
worker ``consolidate_turn`` lo pisa en el turno del usuario, en la misma transacción
que escribe la memoria, y una re-entrega del mensaje que lo encuentra distinto de
``created_at`` no vuelve a escribir (``app/workflows/_turn_marker.py``). Sin
migración: es una columna que ya existía.

A pesar de ser operativa, el ``content`` viaja **cifrado AES-256-GCM per-user**
(``BYTEA``) vía ``app/core/crypto.py``, igual que ``semantic_memory.content`` /
``episodic_memory.summary`` (regla #4: cero PII en claro en la DB). El cifrado lo
hace el store (``ConversationTurnStore``), no el modelo: aquí solo se declara la
columna como ``LargeBinary``.

Orden e idempotencia: ``seq`` es un entero monotónico por sesión (0 = primer
turno del usuario, 1 = primera respuesta del modelo, ...). El
``UniqueConstraint(session_id, seq)`` impide insertar dos turnos con el mismo
orden en la misma sesión. El índice compuesto ``(user_id, session_id, seq)``
sirve el patrón real de queries del store —todas filtran por ``user_id`` +
``session_id`` (next_seq, list_for_session, purge_session) y ordenan por
``seq``— y su prefijo ``(user_id)`` cubre el cascade-delete por usuario; el
índice implícito del UNIQUE cubre el de sesión.

``actions`` (JSONB, nullable): en el turno del modelo, lo que hicieron sus tools
(``TurnAction``: nombre, estado, id opaco, efecto). Va en claro porque no lleva contenido
del usuario: ni títulos ni horarios. Vuelve al historial del modelo para que el turno
siguiente sepa qué se ejecutó (``ChatService._load_history``); nunca sale a un cliente.
NULL en los turnos del usuario y en los del modelo sin tools con efecto.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import Enum, ForeignKey, Index, Integer, LargeBinary, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.enums import TurnRole, enum_values
from app.models.base import Base, TimestampMixin, UUIDPKMixin

__all__ = ["ConversationTurn"]


class ConversationTurn(UUIDPKMixin, TimestampMixin, Base):
    """Un turno crudo (user o modelo) de una sesión de chat.

    Buffer transitorio: el worker episódico lo lee ordenado por ``seq`` al
    cerrar la sesión, resume el transcript y luego purga estas filas. El
    ``content`` está cifrado per-user (lo cifra/descifra el store).
    """

    __tablename__ = "conversation_turns"
    __table_args__ = (
        UniqueConstraint("session_id", "seq", name="uq_conversation_turns_session_id_seq"),
        # Índice único de acceso: matchea WHERE user_id=? AND session_id=? (next_seq,
        # list_for_session, purge_session) y ordena por seq. Reemplaza los 3 índices
        # parciales originales (auditoría backend). El prefijo (user_id) cubre el FK
        # cascade por usuario; el UNIQUE(session_id, seq) cubre el de sesión.
        Index("ix_conversation_turns_user_id_session_id_seq", "user_id", "session_id", "seq"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("sessions.id", ondelete="CASCADE"),
        nullable=False,
    )
    role: Mapped[TurnRole] = mapped_column(
        Enum(TurnRole, name="turn_role_enum", native_enum=True, values_callable=enum_values),
        nullable=False,
    )
    content: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    actions: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB, nullable=True)
