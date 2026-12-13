"""Export completo de la cuenta: todo lo que el backend guarda de la persona.

Lógica de ``GET /v1/users/me/export``. Como ``services/memory.py``, NO importa FastAPI:
señaliza el único camino de error (la fila del user ya no existe) con una excepción de
dominio que el router traduce a 401. El rate-limit, el header de descarga y el shaping
HTTP quedan en el router.

Todo se lee con los stores existentes ligados al ``user_id`` del JWT (aislamiento
estructural: ningún método recibe el ``user_id`` como argumento). Los dos ``select``
propios (sesiones y las sesiones con turnos vivos) también filtran por ese ``user_id``.

Decisiones:

- **Memoria**: se reusa ``MemoryService.export_all`` tal cual, así el bloque ``memory``
  es byte a byte el contrato de ``GET /v1/memory/export``.
- **Turnos crudos**: se descifran con ``ConversationTurnStore.list_for_session`` (el
  mismo camino que usa el worker episódico). Primero se buscan las sesiones que todavía
  tienen turnos, para no hacer una query por cada sesión histórica (la mayoría ya se
  consolidó y purgó).
- **Sin ``audit_log``**: el export de memoria tampoco audita (``audit_log`` registra
  mutaciones de memoria, con una capa y un registro de destino que acá no existen). El
  request es de solo lectura y no commitea nada. El rastro que queda es un log con el
  ``user_id`` opaco y conteos (regla #4: nunca contenido).
- **Push tokens**: el ``token`` de cada dispositivo se descarta antes de validar el
  envelope (ver ``schemas/account_export.py``).
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.memory.conversation_turns import ConversationTurnStore
from app.models.conversation_turn import ConversationTurn
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.account_export import (
    AccountDeviceExport,
    AccountExport,
    AccountGoogleCalendarExport,
    AccountSessionExport,
    AccountTurnExport,
)
from app.schemas.calendar_event import CalendarEventOut
from app.schemas.conversation_turn import ConversationTurnOut
from app.schemas.reminder import ReminderOut
from app.schemas.task import TaskOut
from app.schemas.user import UserOut
from app.services.calendar import CalendarEventStore
from app.services.devices import DeviceTokenStore
from app.services.google_calendar import GoogleCalendarService
from app.services.memory import MemoryService
from app.services.reminders import ReminderStore
from app.services.tasks import TaskStore

logger = logging.getLogger(__name__)

# Versión del formato del export de la cuenta (``AccountExport.version``). Bump al
# evolucionar. Independiente de la versión del ``MemoryExport`` anidado.
_EXPORT_VERSION = 1

# Campos del device que viajan al export. El ``token`` (credencial de envío) queda
# afuera a propósito: se proyecta con esta lista blanca, no con una lista negra.
_DEVICE_EXPORT_FIELDS = ("id", "platform", "last_seen_at")


class AccountExportError(Exception):
    """Base de las señales de dominio del export de la cuenta."""


class AccountNotFoundError(AccountExportError):
    """El ``sub`` del JWT es válido pero ya no tiene fila en ``users``.

    Es la identidad PROPIA caduca: el router responde 401 (re-autenticarse), mismo
    criterio que ``/v1/auth/me`` y ``PATCH /v1/users/me``, nunca 404.
    """


def device_entry(device: dict[str, object]) -> AccountDeviceExport:
    """Proyecta el dict del ``DeviceTokenStore`` al export, SIN el ``token``.

    El store devuelve el dict JSON-safe del wire (strings para UUID / datetime / enum):
    se valida con ``strict=False`` puntual, el mismo criterio que ``schemas/device.py``.
    """
    return AccountDeviceExport.model_validate(
        {field: device[field] for field in _DEVICE_EXPORT_FIELDS}, strict=False
    )


def turn_entry(turn: ConversationTurnOut) -> AccountTurnExport:
    """Proyecta un turno descifrado al export (sin ``user_id`` ni ``updated_at``)."""
    return AccountTurnExport(
        id=turn.id,
        session_id=turn.session_id,
        role=turn.role,
        content=turn.content,
        seq=turn.seq,
        created_at=turn.created_at,
    )


class AccountExportService:
    """Arma el ``AccountExport`` de UN usuario, ligado al ``user_id`` del JWT.

    Se construye por request (como ``MemoryService``). El embedder/reranker viajan solo
    porque los stores de memoria los piden en su ``__init__``; el export no embeddea.
    """

    def __init__(
        self,
        session: AsyncSession,
        user_id: UUID,
        *,
        embedder: EmbeddingClient,
        reranker: Reranker,
    ) -> None:
        self._session = session
        self._user_id = user_id
        self._memory = MemoryService(session, user_id, embedder=embedder, reranker=reranker)
        self._turns = ConversationTurnStore(session, user_id)
        self._events = CalendarEventStore(session, user_id)
        self._tasks = TaskStore(session, user_id)
        self._reminders = ReminderStore(session, user_id)
        self._devices = DeviceTokenStore(session, user_id)

    async def export_all(self) -> AccountExport:
        """Todo lo del usuario, completo y sin paginar.

        Raises:
            AccountNotFoundError: el user del token ya no existe (router → 401).
        """
        user = await self._session.get(User, self._user_id)
        if user is None:
            raise AccountNotFoundError
        profile = UserOut.model_validate(user)

        link = await GoogleCalendarService(self._session, self._user_id, None).get_link()
        sessions = await self._list_sessions()
        turns = await self._list_turns([s.id for s in sessions])

        export = AccountExport(
            version=_EXPORT_VERSION,
            exported_at=datetime.now(UTC),
            profile=profile,
            memory=await self._memory.export_all(),
            sessions=sessions,
            turns=turns,
            events=[
                CalendarEventOut.model_validate(e, strict=False)
                for e in await self._events.list_all()
            ],
            tasks=[TaskOut.model_validate(t, strict=False) for t in await self._tasks.list_tasks()],
            reminders=[
                ReminderOut.model_validate(r, strict=False)
                for r in await self._reminders.list_all()
            ],
            devices=[device_entry(d) for d in await self._devices.list_for_user()],
            # Sin el refresh token: solo el estado (ADR-041 D6).
            google_calendar=(
                None
                if link is None
                else AccountGoogleCalendarExport(
                    status=link.status,
                    last_synced_at=link.last_synced_at,
                    connected_at=link.connected_at,
                )
            ),
        )
        # Regla #4: solo el id opaco y conteos, nunca contenido.
        logger.info(
            "account export: user=%s sessions=%d turns=%d events=%d tasks=%d "
            "reminders=%d devices=%d",
            self._user_id,
            len(export.sessions),
            len(export.turns),
            len(export.events),
            len(export.tasks),
            len(export.reminders),
            len(export.devices),
        )
        return export

    async def _list_sessions(self) -> list[AccountSessionExport]:
        """Las sesiones de chat del user, de la más vieja a la más nueva."""
        stmt = (
            select(ChatSession)
            .where(ChatSession.user_id == self._user_id)
            .order_by(ChatSession.started_at.asc(), ChatSession.id.asc())
        )
        rows = (await self._session.execute(stmt)).scalars().all()
        return [
            AccountSessionExport(
                id=row.id, mode=row.mode, started_at=row.started_at, ended_at=row.ended_at
            )
            for row in rows
        ]

    async def _session_ids_with_turns(self) -> set[UUID]:
        """Las sesiones del user que todavía tienen turnos crudos (sin descifrar nada)."""
        stmt = (
            select(ConversationTurn.session_id)
            .where(ConversationTurn.user_id == self._user_id)
            .distinct()
        )
        return set((await self._session.execute(stmt)).scalars().all())

    async def _list_turns(self, ordered_session_ids: list[UUID]) -> list[AccountTurnExport]:
        """Los turnos vivos, descifrados, en el orden de las sesiones y por ``seq``.

        ``ordered_session_ids`` fija el orden (el de ``_list_sessions``). Una sesión con
        turnos que no esté en esa lista no debería aparecer: las dos queries filtran
        por el mismo ``user_id`` y la app crea cada turno en una sesión del mismo user.
        La DB no lo garantiza (los FKs de ``user_id`` y ``session_id`` son
        independientes), así que si aparece, o si las dos lecturas se cruzan con un
        alta concurrente, se agrega al final para no perder datos.
        """
        with_turns = await self._session_ids_with_turns()
        if not with_turns:
            return []
        order = [sid for sid in ordered_session_ids if sid in with_turns]
        order.extend(sorted(with_turns.difference(order), key=str))
        turns: list[AccountTurnExport] = []
        for session_id in order:
            turns.extend(turn_entry(t) for t in await self._turns.list_for_session(session_id))
        return turns
