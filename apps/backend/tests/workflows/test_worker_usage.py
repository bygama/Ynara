"""La consolidación (turno y sesión) y la pasada del agente suman al uso del día.

Antes solo se medían los turnos del chat y el clasificador: lo que gastaban los workers no
entraba en ``llm_usage_daily`` ni en el tope. Contra la DB de tests (``integration``), con
el modelo de precio conocido para ver también el costo.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.pricing import MODEL_PRICES, cost_micros
from app.llm.schemas import CompletionResult
from app.memory.conversation_turns import ConversationTurnStore
from app.models.llm_usage import LlmUsageDaily
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.conversation_turn import ConversationTurnCreate
from app.services.usage import usage_day
from app.workflows.agent_pass import _async_agent_pass
from app.workflows.consolidation import _async_consolidate, _async_consolidate_session

pytestmark = pytest.mark.integration

_MODEL = "claude-sonnet-5-5"


def _llm(text: str) -> FakeLlmClient:
    client = FakeLlmClient(models=frozenset({"agente"}))
    client.queue_result(
        CompletionResult(
            text=text,
            finish_reason="stop",
            prompt_tokens=1000,
            completion_tokens=100,
            model_name=_MODEL,
            latency_ms=1.0,
            cache_read_tokens=600,
        )
    )
    return client


async def _seed(session: AsyncSession) -> tuple[UUID, UUID]:
    user = User()
    session.add(user)
    await session.flush()
    chat = ChatSession(user_id=user.id, mode=Mode.PRODUCTIVIDAD)
    session.add(chat)
    await session.flush()
    store = ConversationTurnStore(session, user.id)
    for seq, (role, content) in enumerate(
        [(TurnRole.USER, "vivo en Rosario"), (TurnRole.MODEL, "anotado")]
    ):
        await store.add(
            ConversationTurnCreate(session_id=chat.id, role=role, content=content, seq=seq)
        )
    return user.id, chat.id


async def _usage(session: AsyncSession, user_id: UUID) -> LlmUsageDaily:
    row = await session.scalar(
        select(LlmUsageDaily).where(
            LlmUsageDaily.user_id == user_id,
            LlmUsageDaily.day == usage_day(datetime.now(UTC)),
            LlmUsageDaily.model == _MODEL,
        )
    )
    assert row is not None, "el worker no sumó su uso"
    return row


def _expected_cost() -> int:
    return cost_micros(
        MODEL_PRICES[_MODEL], prompt_tokens=1000, completion_tokens=100, cache_read_tokens=600
    )


async def test_consolidate_turn_records_its_usage(db_session: AsyncSession) -> None:
    user_id, chat_id = await _seed(db_session)
    ops = [{"op": "ADD", "layer": "semantic", "content": "Vive en Rosario."}]

    await _async_consolidate(
        user_id=str(user_id),
        session_id=str(chat_id),
        turn_seq=0,
        mode="productividad",
        llm_client=_llm(json.dumps(ops)),
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        session=db_session,
    )

    row = await _usage(db_session, user_id)
    assert (row.calls, row.prompt_tokens, row.cache_read_tokens) == (1, 1000, 600)
    assert row.cost_micros == _expected_cost()


async def test_consolidate_session_records_its_usage(db_session: AsyncSession) -> None:
    user_id, chat_id = await _seed(db_session)

    await _async_consolidate_session(
        user_id=str(user_id),
        session_id=str(chat_id),
        mode="productividad",
        llm_client=_llm(json.dumps({"summary": "Contó dónde vive.", "topics": {}})),
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        session=db_session,
    )

    row = await _usage(db_session, user_id)
    assert (row.calls, row.completion_tokens) == (1, 100)
    assert row.cost_micros == _expected_cost()


async def test_agent_pass_records_its_usage(db_session: AsyncSession) -> None:
    user_id, chat_id = await _seed(db_session)

    await _async_agent_pass(
        user_id=str(user_id),
        session_id=str(chat_id),
        user_msg="vivo en Rosario",
        model_response="anotado",
        mode="productividad",
        llm_client=_llm("nada que agendar"),
        session=db_session,
    )

    row = await _usage(db_session, user_id)
    assert row.calls == 1
    assert row.cost_micros == _expected_cost()
