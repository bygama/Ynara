"""Un stream cortado antes del ``usage`` en un modo con modelo propio (ADR-044 D6).

La fila de uso no puede decir si el turno era de salud: va siempre al alias base del modo.
"""

from __future__ import annotations

import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.enums import Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.errors import LlmUnavailableError
from app.llm.schemas import CompletionChunk
from app.llm.turn_events import TurnEvents
from app.llm.usage import ModelUsage
from app.schemas.chat import ChatHttpRequest
from app.services.chat import ChatService
from tests.services.test_chat_memory_pause import _db


@pytest.mark.parametrize(
    ("text", "asked"),
    [("contame algo lindo", "vida"), ("tomé ibuprofeno", "conversacional")],
)
async def test_a_cut_stream_is_recorded_under_the_base_alias(text: str, asked: str) -> None:
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente", "vida"}))
    llm.queue_chunks([CompletionChunk(delta_text="Ho"), LlmUnavailableError("corte")])
    service = ChatService(
        _db(),
        uuid.uuid4(),
        llm_client=llm,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
    )
    store = MagicMock()
    store.list_recent_for_session = AsyncMock(return_value=[])
    record = AsyncMock()
    with (
        patch("app.services.chat.ConversationTurnStore", return_value=store),
        patch("app.services.chat.LlmUsageStore", return_value=MagicMock(record=record)),
        patch("app.llm.router.render_context_block", new=AsyncMock(return_value="")),
    ):
        await service.run_turn(
            MagicMock(id=uuid.uuid4()),
            ChatHttpRequest(text=text, mode=Mode.VIDA),
            events=TurnEvents(AsyncMock()),
            sensitive=False,
        )

    assert [call["model"] for call in llm.stream_calls] == [asked]
    tally = record.await_args.kwargs["tally"]
    assert tally.by_model() == {"conversacional": ModelUsage(calls=1, unknown_calls=1)}
