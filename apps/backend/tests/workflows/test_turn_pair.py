"""Tests unitarios de ``load_turn_pair`` y del enqueue por referencia."""

from __future__ import annotations

import base64
import operator
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import Select

from app.core.crypto import encrypt_for_user
from app.enums import Mode, TurnRole
from app.llm.schemas import ChatResponse
from app.models.session import ChatSession
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService
from app.workflows._turn_marker import load_previous_reply, load_turn_pair


@pytest.fixture(autouse=True)
def _master_key(monkeypatch: pytest.MonkeyPatch) -> None:
    key = base64.b64encode(b"0" * 32).decode("ascii")
    monkeypatch.setenv("MEMORY_ENCRYPTION_MASTER_KEY", key)
    from app.core.config import get_settings

    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def _session_returning(rows: list[tuple[object, ...]]) -> MagicMock:
    session = MagicMock()
    exec_result = MagicMock()
    exec_result.all.return_value = rows
    session.execute = AsyncMock(return_value=exec_result)
    return session


async def test_load_turn_pair_decrypts_user_and_model_turns() -> None:
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()
    rows = [
        (0, TurnRole.USER, encrypt_for_user(user_id, "vivo en Rosario")),
        (1, TurnRole.MODEL, encrypt_for_user(user_id, "anotado")),
    ]
    pair = await load_turn_pair(
        _session_returning(rows), user_id=user_id, session_id=session_id, seq=0
    )
    assert pair == ("vivo en Rosario", "anotado")


async def test_load_turn_pair_returns_none_when_incomplete() -> None:
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()
    only_user = [(0, TurnRole.USER, encrypt_for_user(user_id, "hola"))]
    assert (
        await load_turn_pair(
            _session_returning(only_user), user_id=user_id, session_id=session_id, seq=0
        )
        is None
    )
    assert (
        await load_turn_pair(_session_returning([]), user_id=user_id, session_id=session_id, seq=0)
        is None
    )


async def test_load_turn_pair_returns_none_when_roles_do_not_match() -> None:
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()
    swapped = [
        (0, TurnRole.MODEL, encrypt_for_user(user_id, "al reves")),
        (1, TurnRole.USER, encrypt_for_user(user_id, "al reves")),
    ]
    assert (
        await load_turn_pair(
            _session_returning(swapped), user_id=user_id, session_id=session_id, seq=0
        )
        is None
    )


async def test_load_previous_reply_asks_for_the_last_turn_before() -> None:
    user_id, session_id = uuid.uuid4(), uuid.uuid4()
    said = encrypt_for_user(user_id, "¿Querés que lo recuerde?")
    session = _session_returning([(TurnRole.MODEL, said)])

    reply = await load_previous_reply(session, user_id=user_id, session_id=session_id, seq=4)

    assert reply == "¿Querés que lo recuerde?"
    query = session.execute.await_args.args[0].compile()
    assert set(query.params.values()) == {user_id, session_id, 4, 1}  # seq < 4, LIMIT 1
    assert "ORDER BY conversation_turns.seq DESC" in str(query)


class _TurnTable:
    """``conversation_turns`` en memoria: aplica el ``WHERE`` y devuelve el último turno."""

    def __init__(self) -> None:
        self.rows: list[dict[str, object]] = []

    def add(self, user_id: uuid.UUID, session_id: uuid.UUID, *texts: str) -> None:
        for seq, text in enumerate(texts):
            role = TurnRole.MODEL if seq % 2 else TurnRole.USER
            self.rows.append(
                {
                    "user_id": user_id,
                    "session_id": session_id,
                    "seq": seq,
                    "role": role,
                    "content": encrypt_for_user(user_id, text),
                }
            )

    async def execute(self, statement: Select[tuple[TurnRole, bytes]]) -> MagicMock:
        found = self.rows
        for clause in statement.whereclause.clauses:  # type: ignore[union-attr]
            assert clause.operator in (operator.eq, operator.lt)
            key, value = clause.left.key, clause.right.value
            found = [row for row in found if clause.operator(row[key], value)]
        last = sorted(found, key=lambda row: row["seq"], reverse=True)[:1]  # type: ignore[arg-type,return-value]
        return MagicMock(all=lambda: [(row["role"], row["content"]) for row in last])


async def test_load_previous_reply_never_crosses_people_or_sessions() -> None:
    """Dos personas con turnos en las mismas posiciones, y una con dos conversaciones."""
    ana, beto = uuid.uuid4(), uuid.uuid4()
    ana_1, ana_2, beto_1 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    table = _TurnTable()
    table.add(ana, ana_1, "a0", "ana dijo 1", "a2", "ana dijo 3", "a4", "ana dijo 5")
    table.add(ana, ana_2, "a0", "otra charla", "a2", "otra charla")
    table.add(beto, beto_1, "b0", "beto dijo 1", "b2", "beto dijo 3")

    async def previous(user_id: uuid.UUID, session_id: uuid.UUID, seq: int) -> str | None:
        return await load_previous_reply(
            table,  # type: ignore[arg-type]
            user_id=user_id,
            session_id=session_id,
            seq=seq,
        )

    # Solo la respuesta inmediatamente anterior, ni las de antes ni la del propio turno.
    assert await previous(ana, ana_1, 2) == "ana dijo 1"
    assert await previous(ana, ana_1, 4) == "ana dijo 3"
    assert await previous(beto, beto_1, 2) == "beto dijo 1"
    # El primer turno no tiene anterior, y el de la persona no cuenta como de Ynara.
    assert await previous(ana, ana_1, 0) is None
    assert await previous(ana, ana_1, 3) is None
    # Editar o repetir un mensaje deja un hueco: vale lo último que quedó, como en el chat.
    table.rows = [row for row in table.rows if row["seq"] not in (4, 5)]
    assert await previous(ana, ana_1, 6) == "ana dijo 3"
    # Una persona con la sesión de la otra no lee nada.
    assert await previous(beto, ana_1, 2) is None
    assert await previous(ana, beto_1, 2) is None


async def test_enqueue_consolidation_sends_only_references() -> None:
    user_id = uuid.uuid4()
    chat_session = ChatSession(id=uuid.uuid4(), user_id=user_id, mode=Mode.PRODUCTIVIDAD)
    service = ChatService(
        session=MagicMock(),
        user_id=user_id,
        llm_client=MagicMock(),
        embedder=MagicMock(),
        reranker=MagicMock(),
    )
    body = ChatHttpRequest(text="mensaje privado", mode=Mode.PRODUCTIVIDAD)
    resp = ChatResponse(
        text="respuesta privada",
        session_id=str(chat_session.id),
        model_used="agente",
        finish_reason="stop",
    )

    with patch("app.services.chat.consolidate_turn") as mock_task:
        mock_task.delay = MagicMock()
        await service._enqueue_consolidation(chat_session, body=body, resp=resp, turn_seq=2)

    mock_task.delay.assert_called_once()
    kwargs = mock_task.delay.call_args.kwargs
    assert set(kwargs) == {"user_id", "session_id", "turn_seq", "mode", "enqueued_at"}
    assert kwargs["user_id"] == str(user_id)
    assert kwargs["session_id"] == str(chat_session.id)
    assert kwargs["turn_seq"] == 2
    assert kwargs["mode"] == "productividad"
    assert "mensaje privado" not in str(kwargs)
    assert "respuesta privada" not in str(kwargs)


async def test_enqueue_consolidation_skips_when_turn_not_persisted() -> None:
    user_id = uuid.uuid4()
    chat_session = ChatSession(id=uuid.uuid4(), user_id=user_id, mode=Mode.PRODUCTIVIDAD)
    service = ChatService(
        session=MagicMock(),
        user_id=user_id,
        llm_client=MagicMock(),
        embedder=MagicMock(),
        reranker=MagicMock(),
    )
    body = ChatHttpRequest(text="hola", mode=Mode.PRODUCTIVIDAD)
    resp = ChatResponse(
        text="chau",
        session_id=str(chat_session.id),
        model_used="agente",
        finish_reason="stop",
    )

    with patch("app.services.chat.consolidate_turn") as mock_task:
        mock_task.delay = MagicMock()
        await service._enqueue_consolidation(chat_session, body=body, resp=resp, turn_seq=None)

    mock_task.delay.assert_not_called()
