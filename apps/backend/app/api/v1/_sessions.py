"""Helper de ciclo de vida de ChatSession para el endpoint /v1/chat.

``resolve_chat_session`` resuelve (crea o valida) la sesión activa del
usuario antes de invocar el router LLM. NO commitea: el commit lo hace el
endpoint al final del request, después de que route() devuelve (fix del
bug de commit-temprano documentado en las decisiones de diseño M9).

Una sesión cerrada (``ended_at``) o inactiva (``SESSION_IDLE_CLOSE_MINUTES`` sin
turnos) no recibe más turnos: el mensaje abre una sesión nueva y su id vuelve al
cliente en la respuesta (``session_id`` del JSON o del evento ``done``), que el
cliente adopta. La vieja la cierra el beat ``close_idle_sessions``. La excepción es un
turno que reescribe la sesión (``drop_last_turns``): ese da 409 ``session_ended``.

Con ``mode: "auto"`` (ADR-035 D5) cada sesión sigue teniendo un solo modo: si el modo
elegido no es el de la sesión abierta, el turno abre otra en ese modo (en vez del 409),
y la vieja la cierra el mismo beat. El primer turno de la nueva ve los últimos
intercambios de la vieja como historial (ADR-038 D2, ``ChatService.run_turn``).

En una charla nueva el cliente puede elegir el id de la sesión (``new_session_id``): si la red
se corta antes del 200, el reintento con el mismo id sigue la que ya se creó
(``find_or_reserve_session``).
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import Mode
from app.models.session import ChatSession
from app.services.session_idle import is_idle

# Código del 409 de un turno que reescribe (``drop_last_turns``) una sesión terminada.
# Espejo de ``CHAT_SESSION_ENDED_CODE`` en ``packages/shared-schemas/src/chat.ts``.
SESSION_ENDED_CODE = "session_ended"
SESSION_ENDED_MESSAGE = "la sesion ya termino: no se pueden reemplazar sus mensajes"

# Código del 409 de un turno que reescribe (``drop_last_turns``) un intercambio que no
# se puede borrar (ADR-038 D1). Neutro a propósito: no dice por qué (ADR-030 D7).
# Espejo de ``CHAT_TURN_NOT_REPLACEABLE_CODE`` en ``packages/shared-schemas/src/chat.ts``.
TURN_NOT_REPLACEABLE_CODE = "turn_not_replaceable"
TURN_NOT_REPLACEABLE_MESSAGE = "ese mensaje no se puede reemplazar: mandalo como mensaje nuevo"

# Código del 404 de una sesión del chat ajena o inexistente (mismo para las dos: sin
# oráculo de existencia ajena). Con código, el cliente la distingue de cualquier otro
# 404 (un proxy durante un deploy) antes de olvidar la sesión de la conversación (#634).
# Espejo de ``CHAT_SESSION_NOT_FOUND_CODE`` en ``packages/shared-schemas/src/chat.ts``.
SESSION_NOT_FOUND_CODE = "session_not_found"
SESSION_NOT_FOUND_MESSAGE = "sesion no encontrada"


class SessionIdInUseError(Exception):
    """Otro turno en curso está creando la sesión con ese ``new_session_id``."""


async def resolve_chat_session(
    session: AsyncSession,
    *,
    user_id: UUID,
    session_id: UUID | None,
    mode: Mode,
    now: datetime | None = None,
    idle_minutes: int | None = None,
    allow_mode_mismatch: bool = False,
    new_session_on_mode_change: bool = False,
    resume_only: bool = False,
    ended: bool | None = None,
    new_session_id: UUID | None = None,
) -> ChatSession:
    """Crea o valida la ChatSession del usuario para el turno de chat.

    - ``session_id`` es ``None`` → crea una nueva ChatSession, hace
      ``flush()`` para que el ORM asigne el id (sin commit; el commit lo
      hace el endpoint al final del request). Con ``new_session_id``, la crea con ese id:
      tiene que estar reservado (``find_or_reserve_session``).
    - ``session_id`` presente → busca la sesión; lanza 404
      ``{"detail": {"code": "session_not_found", "message"}}`` si no existe o
      pertenece a otro usuario (sin dar oráculo de existencia ajena).
    - Si la sesión ya terminó (cerrada, o sin turnos hace
      ``SESSION_IDLE_CLOSE_MINUTES``) → crea una nueva en el ``mode`` pedido, igual
      que con ``session_id`` ``None``. No la cierra acá: lo hace el beat, que
      además encola la consolidación episódica post-commit.
    - Con ``resume_only`` (un turno con ``drop_last_turns``), una sesión terminada da
      409 ``{"detail": {"code": "session_ended", "message"}}`` en vez de abrir otra: el
      turno reemplaza mensajes de ESA conversación, y en una nueva el borrado no tocaría
      nada y el modelo respondería sin el historial. No se reabre: el beat ya pudo
      cerrarla, consolidarla y purgar sus turnos.
    - Sesión abierta con otro modo → 409, salvo con ``allow_mode_mismatch``: el turno
      de crisis se escribe en la sesión abierta, en su modo (ADR-030 D7, la crisis
      queda en el modo vigente). Con ``new_session_on_mode_change`` (``mode: "auto"``,
      ADR-035 D5), abre una sesión nueva en ``mode``, sin cerrar la vieja.

    ``ended`` es ``has_ended`` de esa misma sesión si el caller ya lo calculó en este
    turno (``mode: "auto"``): así la inactividad se mira una sola vez por turno.

    ``now`` e ``idle_minutes`` son inyectables para tests (default: reloj real y
    ``SESSION_IDLE_CLOSE_MINUTES``).

    No propaga errores del ORM; si hay un problema de infraestructura el
    ``get_db()`` wrapper hace rollback.
    """
    if session_id is None:
        return await _new_session(session, user_id=user_id, mode=mode, session_id=new_session_id)

    cs = await session.get(ChatSession, session_id)

    if cs is None or cs.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": SESSION_NOT_FOUND_CODE, "message": SESSION_NOT_FOUND_MESSAGE},
        )

    if ended is None:
        ended = await has_ended(session, cs, now=now, idle_minutes=idle_minutes)
    if ended:
        if resume_only:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": SESSION_ENDED_CODE, "message": SESSION_ENDED_MESSAGE},
            )
        return await _new_session(session, user_id=user_id, mode=mode)

    if cs.mode != mode and new_session_on_mode_change:
        return await _new_session(session, user_id=user_id, mode=mode)

    if cs.mode != mode and not allow_mode_mismatch:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="no se puede cambiar de modo en una sesion abierta",
        )

    return cs


async def has_ended(
    session: AsyncSession,
    cs: ChatSession,
    *,
    now: datetime | None = None,
    idle_minutes: int | None = None,
) -> bool:
    """``True`` si la sesión ya terminó: cerrada (``ended_at``) o inactiva.

    Un turno sobre una sesión terminada abre otra (o da 409 ``session_ended`` si la
    reescribe); una terminada no sostiene la crisis ni lleva intercambios (ADR-038).
    """
    if cs.ended_at is not None:
        return True
    return await is_idle(session, cs, now=now or datetime.now(UTC), idle_minutes=idle_minutes)


async def previous_session(
    session: AsyncSession, *, user_id: UUID, session_id: UUID | None
) -> ChatSession | None:
    """La sesión que el cliente quiere seguir, para elegir el modo de un pedido ``auto``.

    ``None`` sin ``session_id``. Una sesión ajena o inexistente da 404 antes de llamar
    al clasificador (mismo 404 que ``resolve_chat_session``, sin oráculo de existencia
    ajena). Una sesión cerrada o inactiva igual se devuelve: su modo es la pista de cómo
    venía la conversación, aunque el turno vaya a abrir otra. Con ella se decide además
    si la crisis sigue en Bienestar y de dónde viene un cambio de modo (ADR-038).
    """
    if session_id is None:
        return None
    cs = await session.get(ChatSession, session_id)
    if cs is None or cs.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": SESSION_NOT_FOUND_CODE, "message": SESSION_NOT_FOUND_MESSAGE},
        )
    return cs


async def find_or_reserve_session(
    session: AsyncSession, *, user_id: UUID, new_session_id: UUID
) -> UUID | None:
    """El id si esa sesión ya existe, o ``None`` si hay que crearla.

    Una de otra persona da el mismo 404 que un ``session_id`` ajeno. Para crearla deja el id
    reservado hasta el fin de la transacción: dos pedidos a la vez no chocan al insertarla, y el
    segundo no se queda esperando a que el primero termine de llamar al modelo.

    Raises:
        SessionIdInUseError: otro turno la está creando y todavía no hizo commit.
    """
    cs = await session.get(ChatSession, new_session_id)
    if cs is None:
        digest = hashlib.blake2b(b"ynara.chat_session:" + new_session_id.bytes, digest_size=8)
        key = int.from_bytes(digest.digest(), "big", signed=True)
        if not await session.scalar(select(func.pg_try_advisory_xact_lock(key))):
            raise SessionIdInUseError
        # De nuevo, ya con el id reservado: el otro turno pudo terminar en el medio.
        cs = await session.get(ChatSession, new_session_id)
        if cs is None:
            return None
    if cs.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": SESSION_NOT_FOUND_CODE, "message": SESSION_NOT_FOUND_MESSAGE},
        )
    return new_session_id


async def _new_session(
    session: AsyncSession, *, user_id: UUID, mode: Mode, session_id: UUID | None = None
) -> ChatSession:
    """Crea una ChatSession y hace ``flush()`` para que el ORM asigne el id (sin commit)."""
    cs = ChatSession(user_id=user_id, mode=mode)
    if session_id is not None:
        cs.id = session_id
    session.add(cs)
    await session.flush()
    return cs
