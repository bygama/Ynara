"""Tests unit de ``ChatService``: ``_load_history`` y el encolado de la consolidación.

Foco: mapeo de roles (USER→user, MODEL→assistant) y fallback defensivo para roles
inesperados. Usa ``ConversationTurnStore`` mockeado para no tocar DB.
"""

from __future__ import annotations

import itertools
import uuid
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.enums import TurnRole
from app.llm.schemas import ChatMessage
from app.schemas.conversation_turn import ConversationTurnOut, TurnAction

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _turn(
    role: TurnRole,
    content: str,
    seq: int = 0,
    user_id: uuid.UUID | None = None,
    session_id: uuid.UUID | None = None,
    actions: list[TurnAction] | None = None,
) -> ConversationTurnOut:
    """Construye un ``ConversationTurnOut`` mínimo para los tests."""
    return ConversationTurnOut(
        actions=actions,
        id=uuid.uuid4(),
        user_id=user_id or uuid.uuid4(),
        session_id=session_id or uuid.uuid4(),
        role=role,
        content=content,
        seq=seq,
        created_at=datetime.now(),
        updated_at=datetime.now(),
    )


def _make_service(
    user_id: uuid.UUID | None = None,
) -> tuple[object, uuid.UUID]:
    """Instancia un ``ChatService`` con deps dummy (no se llama nada real)."""
    from app.services.chat import ChatService

    uid = user_id or uuid.uuid4()
    service = ChatService(
        session=MagicMock(),
        user_id=uid,
        llm_client=MagicMock(),
        embedder=MagicMock(),
        reranker=MagicMock(),
    )
    return service, uid


# ---------------------------------------------------------------------------
# Tests de mapeo de rol y fallback defensivo
# ---------------------------------------------------------------------------


async def test_load_history_maps_user_and_model_roles() -> None:
    """USER→'user' y MODEL→'assistant' en el ChatMessage resultante."""
    service, _ = _make_service()

    turns = [
        _turn(TurnRole.USER, "pregunta del user", seq=0),
        _turn(TurnRole.MODEL, "respuesta del modelo", seq=1),
    ]

    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=turns)
        mock_store_cls.return_value = store_instance

        result, replaced = await service._load_history(chat_session)
        assert replaced is None

    assert len(result) == 2
    assert result[0] == ChatMessage(role="user", content="pregunta del user")
    assert result[1] == ChatMessage(role="assistant", content="respuesta del modelo")


async def test_load_history_appends_the_actions_line_to_model_turns() -> None:
    """Lo que hicieron las tools vuelve al final del turno del modelo, igual en cada carga."""
    from app.services.turn_actions import render_actions_line

    service, _ = _make_service()
    event_id = str(uuid.uuid4())
    actions = [TurnAction(name="calendar.create_event", status="ok", id=event_id, effect="created")]
    turns = [
        _turn(TurnRole.USER, "agendame café", seq=0),
        _turn(TurnRole.MODEL, "Listo, agendado.", seq=1, actions=actions),
        _turn(TurnRole.USER, "gracias", seq=2),
        _turn(TurnRole.MODEL, "De nada.", seq=3),
    ]
    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=turns)
        mock_store_cls.return_value = store_instance

        first, _ = await service._load_history(chat_session)
        second, _ = await service._load_history(chat_session)

    assert first[1] == ChatMessage(
        role="assistant", content=f"Listo, agendado.\n\n{render_actions_line(actions)}"
    )
    assert first[0].content == "agendame café"
    assert first[3].content == "De nada."
    # Byte a byte igual entre cargas: el prefijo cacheado del historial sigue sirviendo.
    assert [m.model_dump_json() for m in first] == [m.model_dump_json() for m in second]


async def test_load_history_fallback_on_unknown_role() -> None:
    """Rol desconocido cae al fallback 'assistant' (no lanza KeyError)."""
    service, _ = _make_service()

    # Fabricar un turno con rol que NO está en el mapeo (simulando un dato inesperado).
    bad_turn = _turn(TurnRole.USER, "contenido", seq=0)
    bad_turn_with_unknown = bad_turn.model_copy(update={"role": "UNKNOWN_ROLE"})  # type: ignore[arg-type]

    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=[bad_turn_with_unknown])
        mock_store_cls.return_value = store_instance

        # No debe lanzar KeyError.
        result, replaced = await service._load_history(chat_session)
        assert replaced is None

    assert len(result) == 1
    assert result[0].role == "assistant"


async def test_load_history_empty_session_returns_empty() -> None:
    """Primer turno de la sesión (sin turnos previos) devuelve lista vacía."""
    service, _ = _make_service()

    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=[])
        mock_store_cls.return_value = store_instance

        result, replaced = await service._load_history(chat_session)
        assert replaced is None

    assert result == []


async def test_load_history_calls_list_recent_with_correct_limit() -> None:
    """Verifica que se llama a ``list_recent_for_session`` con el HISTORY_MAX_MESSAGES correcto."""
    from app.services.chat import _HISTORY_MAX_MESSAGES

    service, _ = _make_service()

    chat_session = MagicMock()
    session_id = uuid.uuid4()
    chat_session.id = session_id

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=[])
        mock_store_cls.return_value = store_instance

        await service._load_history(chat_session)

    store_instance.list_recent_for_session.assert_called_once_with(
        session_id, _HISTORY_MAX_MESSAGES
    )


async def test_load_history_window_start_moves_in_blocks() -> None:
    """La ventana cargada empieza en el mismo turno hasta que salta un bloque entero.

    Simula una sesión que crece un intercambio por turno. El store devuelve los últimos
    ``limit`` turnos, como el real. El primer mensaje cargado cambia solo cada
    ``HISTORY_BLOCK_EXCHANGES`` turnos (no en cada turno, como con los últimos N), siempre
    es una pregunta y la ventana nunca pasa el tope.
    """
    from app.llm.context import HISTORY_BLOCK_EXCHANGES
    from app.services.chat import _HISTORY_MAX_MESSAGES

    service, _ = _make_service()
    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()
    conversation = [
        _turn(TurnRole.USER if seq % 2 == 0 else TurnRole.MODEL, f"turno {seq}", seq=seq)
        for seq in range(2 * _HISTORY_MAX_MESSAGES + 40)
    ]

    firsts: list[str] = []
    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        mock_store_cls.return_value = store_instance
        for exchanges in range(1, len(conversation) // 2 + 1):
            session_turns = conversation[: 2 * exchanges]

            async def _recent(_sid: object, limit: int, turns=session_turns) -> list:
                return turns[-limit:]

            store_instance.list_recent_for_session = _recent
            history, _ = await service._load_history(chat_session)
            assert len(history) <= _HISTORY_MAX_MESSAGES
            assert history[0].role == "user"
            assert history[-1].content == session_turns[-1].content
            firsts.append(history[0].content)

    changes = [i for i in range(1, len(firsts)) if firsts[i] != firsts[i - 1]]
    assert changes
    assert all(b - a == HISTORY_BLOCK_EXCHANGES for a, b in itertools.pairwise(changes))


async def test_load_history_preserves_chronological_order() -> None:
    """El historial se devuelve en el mismo orden que el store (cronológico)."""
    service, _ = _make_service()

    turns = [
        _turn(TurnRole.USER, "primera pregunta", seq=0),
        _turn(TurnRole.MODEL, "primera respuesta", seq=1),
        _turn(TurnRole.USER, "segunda pregunta", seq=2),
        _turn(TurnRole.MODEL, "segunda respuesta", seq=3),
    ]

    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()

    with patch("app.services.chat.ConversationTurnStore") as mock_store_cls:
        store_instance = MagicMock()
        store_instance.list_recent_for_session = AsyncMock(return_value=turns)
        mock_store_cls.return_value = store_instance

        result, replaced = await service._load_history(chat_session)
        assert replaced is None

    assert [m.content for m in result] == [
        "primera pregunta",
        "primera respuesta",
        "segunda pregunta",
        "segunda respuesta",
    ]
    assert [m.role for m in result] == ["user", "assistant", "user", "assistant"]


# ---------------------------------------------------------------------------
# Encolado de la consolidación por turno (ADR-031 D7)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("finish_reason", "enqueued"),
    [("stop", True), ("max_iterations", True), ("degraded", False), ("content_filter", False)],
)
async def test_enqueue_consolidation_skips_degraded_and_refused_turns(
    finish_reason: str, enqueued: bool
) -> None:
    """Un turno rechazado por el proveedor no se consolida, como uno degradado."""
    from app.enums import Mode
    from app.llm.schemas import ChatResponse
    from app.schemas.chat import ChatHttpRequest

    service, _uid = _make_service()
    chat_session = MagicMock(id=uuid.uuid4())
    # Productividad usa el alias agente, que escribe memoria.
    body = ChatHttpRequest(text="agendame el dentista", mode=Mode.PRODUCTIVIDAD)
    resp = ChatResponse(text="listo", session_id="s", finish_reason=finish_reason)
    with patch("app.services.chat.consolidate_turn") as mock_task:
        await service._enqueue_consolidation(  # type: ignore[attr-defined]
            chat_session, body=body, resp=resp, turn_seq=0
        )
    assert mock_task.delay.called is enqueued
