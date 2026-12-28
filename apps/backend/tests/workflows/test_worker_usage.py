"""La consolidación (turno y sesión) y la pasada del agente suman al uso del día.

Antes solo se medían los turnos del chat y el clasificador: lo que gastaban los workers no
entraba en ``llm_usage_daily`` ni en el tope. Contra la DB de tests (``integration``), con
el modelo de precio conocido para ver también el costo.

El worker suma su uso en una transacción propia que commitea en el momento
(``record_usage_apart``), no en su transacción larga: si no, la fila del usuario quedaría
bloqueada con llamadas de red en el medio y el turno del chat esperaría. Por eso estos
tests no usan el fixture ``db_session`` (una transacción externa que nunca commitea):
siembran con commit, corren el worker en su propia sesión, la revierten y borran el
``User`` al final. Que el uso siga ahí después del rollback prueba que va aparte.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.enums import Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.errors import LlmRateLimitError
from app.llm.pricing import MODEL_PRICES, cost_micros
from app.llm.schemas import CompletionResult
from app.llm.usage import UsageTally
from app.memory.conversation_turns import ConversationTurnStore
from app.models.llm_usage import LlmUsageDaily
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.conversation_turn import ConversationTurnCreate
from app.services.usage import LlmUsageStore, usage_day
from app.workflows.agent_pass import _async_agent_pass
from app.workflows.consolidation import _async_consolidate, _async_consolidate_session
from tests.memory_control import control_ok

pytestmark = pytest.mark.integration

_MODEL = "claude-sonnet-5-5"


def _result(text: str) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="stop",
        prompt_tokens=1000,
        completion_tokens=100,
        model_name=_MODEL,
        latency_ms=1.0,
        cache_read_tokens=600,
    )


def _llm(text: str) -> FakeLlmClient:
    client = FakeLlmClient(models=frozenset({"agente"}))
    client.queue_result(_result(text))
    client.queue_result(_result(control_ok(text)))
    return client


@pytest_asyncio.fixture
async def seeded(db_engine: AsyncEngine) -> AsyncIterator[tuple[UUID, UUID]]:
    """Un usuario con una sesión de dos turnos, commiteados; se borra al final."""
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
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
        await session.commit()
        ids = (user.id, chat.id)
    try:
        yield ids
    finally:
        async with AsyncSession(db_engine) as session:
            await session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(ids[0])})
            await session.commit()


async def _usage(engine: AsyncEngine, user_id: UUID) -> LlmUsageDaily:
    async with AsyncSession(engine) as session:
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


async def test_consolidate_turn_records_its_usage(
    db_engine: AsyncEngine, seeded: tuple[UUID, UUID]
) -> None:
    user_id, chat_id = seeded
    ops = [{"op": "ADD", "layer": "semantic", "content": "Vive en Rosario."}]

    async with AsyncSession(db_engine, expire_on_commit=False) as worker:
        await _async_consolidate(
            user_id=str(user_id),
            session_id=str(chat_id),
            turn_seq=0,
            mode="productividad",
            llm_client=_llm(json.dumps(ops)),
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            session=worker,
        )
        await worker.rollback()

    row = await _usage(db_engine, user_id)
    # La extracción y el control de lo que propuso guardar.
    assert (row.calls, row.prompt_tokens, row.cache_read_tokens) == (2, 2000, 1200)
    assert row.cost_micros == 2 * _expected_cost()


async def test_a_failed_control_still_records_what_was_paid(
    db_engine: AsyncEngine, seeded: tuple[UUID, UUID]
) -> None:
    user_id, chat_id = seeded
    client = FakeLlmClient(models=frozenset({"agente"}))
    client.queue_result(
        _result(json.dumps([{"op": "ADD", "layer": "semantic", "content": "Vive en Rosario."}]))
    )
    client.queue_error(LlmRateLimitError("HTTP 429"))

    async with AsyncSession(db_engine, expire_on_commit=False) as worker:
        with pytest.raises(LlmRateLimitError):
            await _async_consolidate(
                user_id=str(user_id),
                session_id=str(chat_id),
                turn_seq=0,
                mode="productividad",
                llm_client=client,
                embedder=FakeEmbeddingClient(),
                reranker=FakeReranker(),
                session=worker,
            )
        await worker.rollback()

    row = await _usage(db_engine, user_id)
    assert (row.calls, row.prompt_tokens) == (1, 1000)


async def test_consolidate_session_records_its_usage(
    db_engine: AsyncEngine, seeded: tuple[UUID, UUID]
) -> None:
    user_id, chat_id = seeded

    async with AsyncSession(db_engine, expire_on_commit=False) as worker:
        await _async_consolidate_session(
            user_id=str(user_id),
            session_id=str(chat_id),
            mode="productividad",
            llm_client=_llm(json.dumps({"summary": "Contó dónde vive.", "topics": {}})),
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            session=worker,
        )
        await worker.rollback()

    row = await _usage(db_engine, user_id)
    assert (row.calls, row.completion_tokens) == (1, 100)
    assert row.cost_micros == _expected_cost()


async def test_agent_pass_records_its_usage(
    db_engine: AsyncEngine, seeded: tuple[UUID, UUID]
) -> None:
    user_id, chat_id = seeded

    async with AsyncSession(db_engine, expire_on_commit=False) as worker:
        await _async_agent_pass(
            user_id=str(user_id),
            session_id=str(chat_id),
            user_msg="vivo en Rosario",
            model_response="anotado",
            mode="productividad",
            llm_client=_llm("nada que agendar"),
            session=worker,
        )
        await worker.rollback()

    row = await _usage(db_engine, user_id)
    assert row.calls == 1
    assert row.cost_micros == _expected_cost()


async def test_a_chat_turn_usage_is_not_blocked_by_an_open_worker_transaction(
    db_engine: AsyncEngine, seeded: tuple[UUID, UUID]
) -> None:
    """Con la transacción del worker abierta, el turno del chat suma a la misma fila.

    Si el worker sumara su uso en su propia transacción, la fila ``(usuario, día,
    modelo)`` quedaría bloqueada hasta su commit y el upsert del chat esperaría: con
    ``lock_timeout`` corto, fallaría con ``LockNotAvailable``.
    """
    user_id, chat_id = seeded
    ops = [{"op": "ADD", "layer": "semantic", "content": "Vive en Rosario."}]
    day = usage_day(datetime.now(UTC))

    async with AsyncSession(db_engine, expire_on_commit=False) as worker:
        await _async_consolidate(
            user_id=str(user_id),
            session_id=str(chat_id),
            turn_seq=0,
            mode="productividad",
            llm_client=_llm(json.dumps(ops)),
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            session=worker,
        )
        assert worker.in_transaction()

        chat_tally = UsageTally()
        chat_tally.add_result(_result("hola"))
        async with AsyncSession(db_engine) as chat:
            await chat.execute(text("SET LOCAL lock_timeout = '2s'"))
            await LlmUsageStore(chat).record(user_id=user_id, day=day, tally=chat_tally)
            await chat.commit()

        await worker.commit()

    row = await _usage(db_engine, user_id)
    assert row.calls == 3
    assert row.cost_micros == 3 * _expected_cost()
