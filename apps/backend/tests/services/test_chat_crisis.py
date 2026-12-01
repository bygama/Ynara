"""Tests unit del protocolo de crisis en ``ChatService.run_turn`` (sin DB).

Con señal de crisis, en los cinco modos: la respuesta es ``CRISIS_RESPONSE``, no se
llama al router (ni al modelo, ni a los embeddings), se persisten los dos turnos, se
commitea una vez, no se encola la consolidación y no se loguea nada. Sin señal, el turno
sigue al router como siempre.
"""

from __future__ import annotations

import logging
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy.exc import OperationalError

from app.enums import Mode, TurnRole
from app.llm.clients.fakes import FakeLlmClient
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.schemas import ChatResponse
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService

_CRISIS_TEXT = "agendame el dentista. igual no se para que, si pienso matarme antes"


class _Nested:
    """SAVEPOINT doble: se puede ``await``-ear (``run_turn``) o usar con ``async with``."""

    async def _ready(self) -> _Nested:
        return self

    def __await__(self):  # type: ignore[no-untyped-def]
        return self._ready().__await__()

    async def __aenter__(self) -> _Nested:
        return self

    async def __aexit__(self, *exc: object) -> bool:
        return False

    async def commit(self) -> None:
        return None

    async def rollback(self) -> None:
        return None


def _session() -> MagicMock:
    session = MagicMock()
    session.commit = AsyncMock()
    session.get = AsyncMock(return_value=None)
    session.begin_nested = MagicMock(side_effect=lambda: _Nested())
    return session


def _store() -> MagicMock:
    store = MagicMock()
    store.next_seq = AsyncMock(return_value=0)
    store.add = AsyncMock()
    store.list_recent_for_session = AsyncMock(return_value=[])
    return store


def _service(session: MagicMock) -> tuple[ChatService, FakeLlmClient, MagicMock]:
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    embedder = MagicMock()
    service = ChatService(
        session, uuid.uuid4(), llm_client=llm, embedder=embedder, reranker=MagicMock()
    )
    return service, llm, embedder


def _chat_session() -> MagicMock:
    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()
    return chat_session


@pytest.mark.parametrize("mode", list(Mode))
async def test_crisis_turn_answers_with_the_protocol_in_every_mode(
    mode: Mode, caplog: pytest.LogCaptureFixture
) -> None:
    session = _session()
    service, llm, embedder = _service(session)
    chat_session = _chat_session()
    store = _store()
    route = AsyncMock()

    caplog.set_level(logging.DEBUG)
    with (
        patch("app.services.chat.ConversationTurnStore", return_value=store),
        patch("app.services.chat.route", new=route),
        patch("app.services.chat.consolidate_turn") as consolidate,
    ):
        resp = await service.run_turn(chat_session, ChatHttpRequest(text=_CRISIS_TEXT, mode=mode))

    assert resp.text == CRISIS_RESPONSE
    assert resp.actions == []
    assert resp.finish_reason == "stop"
    assert resp.reasoning is None
    assert resp.session_id == str(chat_session.id)

    # Ni router, ni modelo, ni embeddings, ni historial.
    route.assert_not_awaited()
    assert llm.complete_calls == []
    assert llm.stream_calls == []
    assert embedder.mock_calls == []
    store.list_recent_for_session.assert_not_awaited()

    # Los dos turnos persistidos, un commit, sin consolidación.
    added = [call.args[0] for call in store.add.await_args_list]
    assert [(turn.role, turn.content, turn.seq) for turn in added] == [
        (TurnRole.USER, _CRISIS_TEXT, 0),
        (TurnRole.MODEL, CRISIS_RESPONSE, 1),
    ]
    session.commit.assert_awaited_once()
    consolidate.delay.assert_not_called()

    # La etiqueta de crisis no queda en ningún log de la app (ADR-030 D7). El DEBUG de
    # Celery que dispara el patch de la tarea no es del turno.
    assert [record for record in caplog.records if record.name.startswith("app")] == []


@pytest.mark.parametrize("text", ["me muero de risa", "mato el tiempo con la play"])
async def test_idioms_still_reach_the_router(text: str) -> None:
    session = _session()
    service, _, _ = _service(session)
    chat_session = _chat_session()
    store = _store()
    route = AsyncMock(
        return_value=ChatResponse(
            text="jaja", actions=[], session_id=str(chat_session.id), finish_reason="stop"
        )
    )

    with (
        patch("app.services.chat.ConversationTurnStore", return_value=store),
        patch("app.services.chat.route", new=route),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(chat_session, ChatHttpRequest(text=text, mode=Mode.VIDA))

    route.assert_awaited_once()
    assert route.await_args.args[0].text == text
    assert resp.text == "jaja"


async def test_crisis_turn_answers_even_if_the_db_fails() -> None:
    """Las líneas de ayuda salen aunque no se pueda guardar el turno."""
    session = _session()
    session.commit = AsyncMock(side_effect=OperationalError("commit", {}, Exception("caída")))
    session.rollback = AsyncMock()
    service, _, _ = _service(session)

    with (
        patch("app.services.chat.ConversationTurnStore", return_value=_store()),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(
            _chat_session(), ChatHttpRequest(text="me quiero matar", mode=Mode.VIDA)
        )

    assert resp.text == CRISIS_RESPONSE
    session.rollback.assert_awaited_once()


async def test_crisis_turn_does_not_depend_on_the_provider() -> None:
    """Con el proveedor caído (el fake levanta si se lo llama), el protocolo sale igual."""
    session = _session()
    service, llm, _ = _service(session)
    llm.queue_error(RuntimeError("proveedor caído"))
    store = _store()

    with (
        patch("app.services.chat.ConversationTurnStore", return_value=store),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(
            _chat_session(), ChatHttpRequest(text="me quiero matar", mode=Mode.BIENESTAR)
        )

    assert resp.text == CRISIS_RESPONSE
    assert llm.complete_calls == []


async def test_crisis_turn_rolls_back_if_the_turns_were_not_saved() -> None:
    """Colisión de ``seq`` agotada (``_persist_turns`` da ``None``): no se commitea la
    sesión sin sus turnos, y las líneas salen igual."""
    session = _session()
    session.rollback = AsyncMock()
    service, _, _ = _service(session)

    persist = AsyncMock(return_value=None)
    with (
        patch.object(service, "_persist_turns", new=persist),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(
            _chat_session(), ChatHttpRequest(text="me quiero matar", mode=Mode.VIDA)
        )

    assert resp.text == CRISIS_RESPONSE
    session.commit.assert_not_awaited()
    session.rollback.assert_awaited_once()
    # Ni el aviso de colisión de ``seq`` sale del turno de crisis (ADR-030 D7).
    assert persist.await_args.kwargs["log"] is False
