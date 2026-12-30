"""Tests unit (sin DB) de la pausa de la memoria en el turno (B9) y de los recuerdos a
mano en el ``done`` del stream (B8).

- ``ChatService.run_turn`` con ``memory_paused`` le pasa la pausa a ``route()`` (las tools
  ``memory.add`` / ``memory.update`` responden «en pausa») y no encola
  ``consolidate_turn``; el turno se guarda igual.
- ``_memory_paused`` del endpoint lee ``preferences.memory_paused`` de la fila del usuario.
- ``_done_payload`` lleva ``memory_refs`` (solo capa + referencia).

``route()``, el store de uso y el de turnos van parchados; la sesión es un ``MagicMock``.
"""

from __future__ import annotations

import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.api.v1.chat import _done_payload, _memory_paused
from app.api.v1.chat import _run_turn as run_endpoint_turn
from app.enums import MemoryLayer, Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.schemas import ChatResponse, CompletionResult, MemoryRef
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService


class _Nested:
    """``begin_nested()``: awaitable (savepoint de las tools) y context manager (el del uso)."""

    def __init__(self) -> None:
        self.rollback = AsyncMock()
        self.commit = AsyncMock()

    def __await__(self) -> Generator[Any, None, _Nested]:
        async def _self() -> _Nested:
            return self

        return _self().__await__()

    async def __aenter__(self) -> _Nested:
        return self

    async def __aexit__(self, *_exc: object) -> bool:
        return False


def _db() -> MagicMock:
    db = MagicMock()
    db.begin_nested = MagicMock(side_effect=lambda: _Nested())
    db.get = AsyncMock(return_value=None)
    db.commit = AsyncMock()
    return db


async def _run_turn(
    *, memory_paused: bool, served: frozenset[str] = frozenset({"agente"})
) -> tuple[dict[str, Any], MagicMock, AsyncMock]:
    """Corre un turno de Productividad (alias agente: escribe memoria) con ``route`` falso."""
    seen: dict[str, Any] = {}

    async def _fake_route(_req: object, **kwargs: Any) -> ChatResponse:
        seen.update(kwargs)
        return ChatResponse(text="listo", session_id="s", finish_reason="stop")

    turns_store = MagicMock()
    turns_store.list_recent_for_session = AsyncMock(return_value=[])
    persist = AsyncMock(return_value=3)
    service = ChatService(
        _db(),
        uuid.uuid4(),
        llm_client=FakeLlmClient(models=served),
        embedder=MagicMock(),
        reranker=MagicMock(),
    )
    with (
        patch("app.services.chat.route", _fake_route),
        patch("app.services.chat.LlmUsageStore", return_value=MagicMock(record=AsyncMock())),
        patch("app.services.chat.ConversationTurnStore", return_value=turns_store),
        patch.object(ChatService, "_persist_turns", persist),
        patch("app.services.chat.consolidate_turn") as consolidate_turn,
    ):
        await service.run_turn(
            SimpleNamespace(id=uuid.uuid4()),  # type: ignore[arg-type]
            ChatHttpRequest(text="acordate que tomo mate", mode=Mode.PRODUCTIVIDAD),
            now=datetime.now(UTC),
            memory_paused=memory_paused,
        )
    return seen, consolidate_turn, persist


async def test_paused_turn_is_saved_but_not_consolidated() -> None:
    seen, consolidate_turn, persist = await _run_turn(memory_paused=True)

    assert seen["memory_paused"] is True
    persist.assert_awaited_once()  # la charla se guarda igual (es el historial)
    consolidate_turn.delay.assert_not_called()


async def test_active_memory_consolidates_as_always() -> None:
    seen, consolidate_turn, _persist = await _run_turn(memory_paused=False)

    assert seen["memory_paused"] is False
    consolidate_turn.delay.assert_called_once()


@pytest.mark.parametrize(
    ("own_key", "hidden"),
    [(None, False), ("estudio", False), ("productividad", True), ("clasificador", False)],
)
async def test_trace_hides_the_model_when_it_would_tell_a_health_turn(
    own_key: str | None, hidden: bool
) -> None:
    """Con un modelo propio (ADR-044), en todos los turnos: este no habla de salud."""
    served = frozenset({"agente", *([own_key] if own_key else [])})
    with patch("app.services.chat.log_turn_trace") as trace:
        await _run_turn(memory_paused=True, served=served)
    assert trace.call_args.kwargs["hide_model"] is hidden


@pytest.mark.parametrize(("chosen", "hidden"), [("memoria", True), ("vida", False)])
async def test_trace_in_automatic_follows_the_chosen_mode(chosen: str, hidden: bool) -> None:
    """Con ``mode: "auto"`` cuenta el modo que eligió el clasificador, no «auto»."""
    llm = FakeLlmClient(models=frozenset({"agente", "conversacional", "memoria", "clasificador"}))
    llm.queue_result(
        CompletionResult(
            text=chosen,
            finish_reason="stop",
            model_name="m",
            prompt_tokens=1,
            completion_tokens=1,
            latency_ms=1.0,
        )
    )
    db = _db()
    service = ChatService(
        db, uuid.uuid4(), llm_client=llm, embedder=MagicMock(), reranker=MagicMock()
    )
    turns_store = MagicMock()
    turns_store.list_recent_for_session = AsyncMock(return_value=[])
    reply = ChatResponse(text="listo", session_id="s", finish_reason="stop")
    check = SimpleNamespace(reached=False, now=datetime.now(UTC))
    chat_session = SimpleNamespace(id=uuid.uuid4())
    with (
        patch("app.api.v1.chat._check_daily_limit", AsyncMock(return_value=check)),
        patch("app.api.v1.chat.previous_session", AsyncMock(return_value=None)),
        patch("app.api.v1.chat.resolve_chat_session", AsyncMock(return_value=chat_session)),
        patch("app.api.v1.chat._memory_paused", AsyncMock(return_value=True)),
        patch("app.services.chat.route", AsyncMock(return_value=reply)),
        patch("app.services.chat.LlmUsageStore", return_value=MagicMock(record=AsyncMock())),
        patch("app.services.chat.ConversationTurnStore", return_value=turns_store),
        patch.object(ChatService, "_persist_turns", AsyncMock(return_value=3)),
        patch("app.services.chat.log_turn_trace") as trace,
    ):
        await run_endpoint_turn(
            db,
            service,
            user_id=uuid.uuid4(),
            body=ChatHttpRequest(text="¿Qué sabés de mí?", mode="auto"),
        )
    assert llm.complete_calls[0]["model"] == "clasificador"
    assert trace.call_args.kwargs["mode"] == chosen
    assert trace.call_args.kwargs["hide_model"] is hidden


@pytest.mark.parametrize(
    ("user", "expected"),
    [
        (None, False),
        (SimpleNamespace(preferences={}), False),
        (SimpleNamespace(preferences={"memory_paused": False}), False),
        (SimpleNamespace(preferences={"memory_paused": True}), True),
    ],
)
async def test_memory_paused_reads_the_preference(user: object, expected: bool) -> None:
    session = MagicMock()
    session.get = AsyncMock(return_value=user)

    assert await _memory_paused(session, uuid.uuid4()) is expected


def test_done_payload_carries_memory_refs() -> None:
    memory_id = str(uuid.uuid4())
    resp = ChatResponse(
        text="hola",
        session_id="s",
        finish_reason="stop",
        memory_refs=[
            MemoryRef(layer=MemoryLayer.SEMANTIC, ref=memory_id),
            MemoryRef(layer=MemoryLayer.PROCEDURAL, ref="tono"),
        ],
    )

    payload = _done_payload(resp, Mode.VIDA)

    assert payload["memory_refs"] == [
        {"layer": "semantic", "ref": memory_id},
        {"layer": "procedural", "ref": "tono"},
    ]


def test_done_payload_without_memory_has_an_empty_list() -> None:
    resp = ChatResponse(text="hola", session_id="s", finish_reason=None)

    payload = _done_payload(resp, Mode.VIDA)

    assert payload["memory_refs"] == []
    assert payload["finish_reason"] == "stop"
