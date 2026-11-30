"""Tope diario de tokens del chat y registro del uso del turno (UNIT, sin DB).

- ``/v1/chat`` y ``/v1/chat/stream`` responden 429 ``daily_limit_reached`` (con
  ``{"error", "detail"}`` y ``Retry-After`` hasta la medianoche) ANTES de resolver la
  sesión y de llamar al modelo, cuando el usuario ya llegó al tope.
- ``ChatService.run_turn`` le pasa a ``route()`` el cliente medido y suma el uso de
  TODAS las llamadas del turno fuera del savepoint, también si el turno degrada.

La DB es un stub; el chequeo contra Postgres de verdad y el upsert los cubren los tests
de integración (``tests/services/test_usage_store.py``, ``tests/api/test_chat_usage.py``).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from httpx import ASGITransport

from app.api.v1._http import DAILY_LIMIT_CODE, DAILY_LIMIT_DETAIL
from app.core.config import get_settings
from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.errors import LlmUnavailableError
from app.llm.schemas import ChatResponse, CompletionResult
from app.llm.usage import MeteredClient, ModelUsage, UsageTally
from app.main import app
from app.schemas.chat import ChatHttpRequest
from app.services.usage import over_daily_limit, usage_day

_PATHS = ("/v1/chat", "/v1/chat/stream")


@pytest.fixture
def stubbed() -> Iterator[SimpleNamespace]:
    """Deps por override, la DB afuera y el chequeo del tope parcheado."""
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    db = MagicMock()

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: FakeEmbeddingClient()
    app.dependency_overrides[get_reranker] = FakeReranker
    resolve = AsyncMock()
    over = AsyncMock(return_value=True)
    try:
        with (
            patch("app.api.v1.chat.resolve_chat_session", resolve),
            patch("app.api.v1.chat.over_daily_limit", over),
        ):
            yield SimpleNamespace(llm=llm, db=db, resolve=resolve, over=over)
    finally:
        app.dependency_overrides.clear()


async def _post(path: str, user_id: uuid.UUID) -> httpx.Response:
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    headers = {"Authorization": f"Bearer {create_access_token(str(user_id))}"}
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post(path, json={"text": "hola", "mode": "vida"}, headers=headers)


@pytest.mark.parametrize("path", _PATHS)
async def test_over_the_limit_answers_429_before_the_model(
    stubbed: SimpleNamespace, path: str
) -> None:
    user_id = uuid.uuid4()
    resp = await _post(path, user_id)

    assert resp.status_code == 429
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json() == {"error": DAILY_LIMIT_CODE, "detail": DAILY_LIMIT_DETAIL}
    retry_after = int(resp.headers["Retry-After"])
    assert 1 <= retry_after <= 25 * 3600  # hasta la medianoche (con margen por DST)
    # Ni sesión ni modelo: el tope corta antes.
    stubbed.resolve.assert_not_awaited()
    assert stubbed.llm.complete_calls == []
    kwargs = stubbed.over.await_args.kwargs
    assert kwargs["user_id"] == user_id
    assert kwargs["limit"] == get_settings().chat_daily_token_limit


def test_daily_limit_message_is_spanish_and_has_no_internals() -> None:
    assert "límite" in DAILY_LIMIT_DETAIL or "tope" in DAILY_LIMIT_DETAIL
    assert "token" not in DAILY_LIMIT_DETAIL.lower()


# ---------- over_daily_limit (umbral) ----------


@pytest.mark.parametrize(
    ("used", "expected"), [(0, False), (999, False), (1000, True), (5000, True)]
)
async def test_over_daily_limit_threshold(used: int, expected: bool) -> None:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=used)
    reached = await over_daily_limit(
        session, user_id=uuid.uuid4(), limit=1000, now=datetime.now(UTC)
    )
    assert reached is expected


# ---------- run_turn: registro del uso ----------


def _result(prompt: int, completion: int) -> CompletionResult:
    return CompletionResult(
        text="ok",
        finish_reason="tool_calls",
        prompt_tokens=prompt,
        completion_tokens=completion,
        model_name="org/agente",
        latency_ms=1.0,
    )


async def test_run_turn_records_every_call_outside_the_savepoint_even_if_degraded() -> None:
    """Dos llamadas: la primera responde, la segunda falla y el turno degrada.

    El uso de la primera se suma igual, después del rollback del savepoint (que descarta
    solo las escrituras de tools) y antes del commit único.
    """
    from app.services.chat import ChatService

    order: list[str] = []
    savepoint = MagicMock()
    savepoint.rollback = AsyncMock(side_effect=lambda: order.append("rollback"))
    savepoint.commit = AsyncMock()
    db = MagicMock()
    db.begin_nested = AsyncMock(return_value=savepoint)
    db.get = AsyncMock(return_value=None)
    db.commit = AsyncMock(side_effect=lambda: order.append("commit"))

    llm = FakeLlmClient(models=frozenset({"agente"}))
    llm.queue_result(_result(300, 40))
    llm.queue_error(LlmUnavailableError("caído"))
    user_id = uuid.uuid4()
    seen: dict[str, Any] = {}

    async def _fake_route(_req: object, **kwargs: Any) -> ChatResponse:
        client = kwargs["llm_client"]
        seen["client"] = client
        await client.complete(model="agente", messages=[])
        with pytest.raises(LlmUnavailableError):
            await client.complete(model="agente", messages=[])
        return ChatResponse(text="perdón", session_id="s", finish_reason="degraded")

    store = MagicMock()

    async def _record(**kwargs: Any) -> None:
        order.append("record")
        seen["record"] = kwargs

    store.record = AsyncMock(side_effect=_record)
    turns_store = MagicMock()
    turns_store.list_recent_for_session = AsyncMock(return_value=[])

    service = ChatService(db, user_id, llm_client=llm, embedder=MagicMock(), reranker=MagicMock())
    with (
        patch("app.services.chat.route", _fake_route),
        patch("app.services.chat.LlmUsageStore", return_value=store),
        patch("app.services.chat.ConversationTurnStore", return_value=turns_store),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(
            SimpleNamespace(id=uuid.uuid4()),  # type: ignore[arg-type]
            ChatHttpRequest(text="hola", mode=Mode.PRODUCTIVIDAD),
        )

    assert resp.finish_reason == "degraded"
    assert isinstance(seen["client"], MeteredClient)
    assert order == ["rollback", "record", "commit"]
    assert seen["record"]["user_id"] == user_id
    assert seen["record"]["day"] == usage_day(datetime.now(UTC))
    tally: UsageTally = seen["record"]["tally"]
    assert tally.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=300, completion_tokens=40, calls=1)
    }
