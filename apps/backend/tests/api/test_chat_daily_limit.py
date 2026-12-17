"""Tope diario de tokens del chat y registro del uso del turno (UNIT, sin DB).

- ``/v1/chat`` y ``/v1/chat/stream`` responden 429 ``daily_limit_reached`` (con
  ``{"error", "detail"}`` y ``Retry-After`` hasta la medianoche) ANTES de resolver la
  sesión y de llamar al modelo, cuando el usuario ya llegó al tope.
- ``over_daily_limit`` toma el lock consultivo del usuario antes de leer el uso; si otro
  turno del mismo usuario no lo suelta a tiempo, el endpoint responde el 429 del rate-limit.
- ``ChatService.run_turn`` le pasa a ``route()`` el cliente medido y suma el uso de
  TODAS las llamadas del turno fuera del savepoint de las tools, también si el turno
  degrada, en un savepoint propio: si el registro falla, el turno se commitea igual.

La DB es un stub; el chequeo contra Postgres de verdad y el upsert los cubren los tests
de integración (``tests/services/test_usage_store.py``, ``tests/api/test_chat_usage.py``).
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator, Generator, Iterator
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.exc import OperationalError

from app.api.v1._chat_stream import CHAT_SESSION_HEADER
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
from app.services.usage import DailyLimitCheck, TurnInProgressError, over_daily_limit, usage_day

_PATHS = ("/v1/chat", "/v1/chat/stream")


@pytest.fixture
def stubbed() -> Iterator[SimpleNamespace]:
    """Deps por override, la DB afuera y el chequeo del tope parcheado."""
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    db = MagicMock()
    db.get = AsyncMock(return_value=None)  # sin fila del usuario: el plan gratuito

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: FakeEmbeddingClient()
    app.dependency_overrides[get_reranker] = FakeReranker
    resolve = AsyncMock()
    over = AsyncMock(return_value=DailyLimitCheck(reached=True, now=datetime.now(UTC)))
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
    assert CHAT_SESSION_HEADER not in resp.headers
    assert resp.json() == {"error": DAILY_LIMIT_CODE, "detail": DAILY_LIMIT_DETAIL}
    retry_after = int(resp.headers["Retry-After"])
    assert 1 <= retry_after <= 25 * 3600  # hasta la medianoche (con margen por DST)
    # Ni sesión ni modelo: el tope corta antes.
    stubbed.resolve.assert_not_awaited()
    assert stubbed.llm.complete_calls == []
    kwargs = stubbed.over.await_args.kwargs
    assert kwargs["user_id"] == user_id
    assert kwargs["limit"] == get_settings().chat_daily_token_limit
    assert kwargs["cost_limit_usd"] == get_settings().chat_daily_cost_limit_usd


@pytest.mark.parametrize(
    "premium_until",
    [None, datetime(2020, 1, 1, tzinfo=UTC)],
    ids=["sin-premium", "premium-vencido"],
)
async def test_without_premium_the_limit_is_the_free_one(
    stubbed: SimpleNamespace, premium_until: datetime | None
) -> None:
    """Sin Premium (o vencido), el tope es el de siempre: ``CHAT_DAILY_*`` (ADR-043)."""
    stubbed.db.get = AsyncMock(return_value=SimpleNamespace(premium_until=premium_until))
    await _post("/v1/chat", uuid.uuid4())

    kwargs = stubbed.over.await_args.kwargs
    assert kwargs["limit"] == get_settings().chat_daily_token_limit
    assert kwargs["cost_limit_usd"] == get_settings().chat_daily_cost_limit_usd


async def test_premium_gets_the_premium_limit(stubbed: SimpleNamespace) -> None:
    """Con ``premium_until`` futuro, el tope es el de Premium (aunque el cobro esté apagado)."""
    until = datetime(2999, 1, 1, tzinfo=UTC)
    stubbed.db.get = AsyncMock(return_value=SimpleNamespace(premium_until=until))
    await _post("/v1/chat", uuid.uuid4())

    kwargs = stubbed.over.await_args.kwargs
    assert kwargs["limit"] == get_settings().premium_chat_daily_token_limit
    assert kwargs["cost_limit_usd"] == get_settings().premium_chat_daily_cost_limit_usd


def test_daily_limit_message_is_spanish_and_has_no_internals() -> None:
    assert "límite" in DAILY_LIMIT_DETAIL or "tope" in DAILY_LIMIT_DETAIL
    assert "token" not in DAILY_LIMIT_DETAIL.lower()


# ---------- over_daily_limit (umbral) ----------


@pytest.mark.parametrize(
    ("used", "expected"), [(0, False), (999, False), (1000, True), (5000, True)]
)
async def test_over_daily_limit_threshold(used: int, expected: bool) -> None:
    statements: list[str] = []

    async def _scalar(stmt: object) -> object:
        statements.append(str(stmt))
        return True if len(statements) == 1 else used

    session = MagicMock()
    session.scalar = AsyncMock(side_effect=_scalar)
    before = datetime.now(UTC)
    check = await over_daily_limit(session, user_id=uuid.uuid4(), limit=1000)
    assert check.reached is expected
    assert check.now >= before
    # El lock del usuario va antes de leer el uso (los turnos del mismo usuario en serie).
    assert len(statements) == 2
    assert "pg_try_advisory_xact_lock" in statements[0]
    assert "llm_usage_daily" in statements[1]


async def test_over_daily_limit_gives_up_when_the_lock_stays_taken() -> None:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=False)
    with pytest.raises(TurnInProgressError):
        await over_daily_limit(session, user_id=uuid.uuid4(), limit=1000, wait_seconds=0.3)
    # Reintentó (cada 0,2 s) y no leyó el uso.
    assert 2 <= session.scalar.await_count <= 3


@pytest.mark.parametrize("path", _PATHS)
async def test_turn_in_progress_answers_the_rate_limit_429(
    stubbed: SimpleNamespace, path: str
) -> None:
    stubbed.over.side_effect = TurnInProgressError
    resp = await _post(path, uuid.uuid4())
    assert resp.status_code == 429
    assert resp.json() == {"detail": "demasiados intentos, intente mas tarde"}
    assert CHAT_SESSION_HEADER not in resp.headers
    assert int(resp.headers["Retry-After"]) == 5
    stubbed.resolve.assert_not_awaited()
    assert stubbed.llm.complete_calls == []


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


# 23:59 del 30/11 en Buenos Aires (02:59 UTC del 1/12).
_LATE_NIGHT = datetime(2026, 12, 1, 2, 59, tzinfo=UTC)


class _Nested:
    """``begin_nested()``: awaitable (savepoint de las tools) y context manager (el del uso)."""

    def __init__(self, order: list[str]) -> None:
        self._order = order
        self.rollback = AsyncMock(side_effect=lambda: order.append("rollback"))
        self.commit = AsyncMock()

    def __await__(self) -> Generator[Any, None, _Nested]:
        async def _self() -> _Nested:
            return self

        return _self().__await__()

    async def __aenter__(self) -> _Nested:
        self._order.append("usage-begin")
        return self

    async def __aexit__(self, exc_type: object, *_rest: object) -> bool:
        self._order.append("usage-rollback" if exc_type else "usage-release")
        return False


def _db(order: list[str]) -> MagicMock:
    db = MagicMock()
    db.begin_nested = MagicMock(side_effect=lambda: _Nested(order))
    db.get = AsyncMock(return_value=None)
    db.commit = AsyncMock(side_effect=lambda: order.append("commit"))
    return db


async def test_run_turn_records_every_call_outside_the_savepoint_even_if_degraded() -> None:
    """Dos llamadas: la primera responde, la segunda falla y el turno degrada.

    El uso de la primera se suma igual, después del rollback del savepoint (que descarta
    solo las escrituras de tools) y antes del commit único.
    """
    from app.services.chat import ChatService

    order: list[str] = []
    db = _db(order)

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
            now=_LATE_NIGHT,
        )

    assert resp.finish_reason == "degraded"
    assert isinstance(seen["client"], MeteredClient)
    assert order == ["rollback", "usage-begin", "record", "usage-release", "commit"]
    assert seen["record"]["user_id"] == user_id
    # El día del ``now`` que chequeó el tope, no el de cuando termina el turno.
    assert seen["record"]["day"] == usage_day(_LATE_NIGHT) == date(2026, 11, 30)
    tally: UsageTally = seen["record"]["tally"]
    assert tally.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=300, completion_tokens=40, calls=1)
    }


async def test_run_turn_survives_a_failed_usage_record(caplog: pytest.LogCaptureFixture) -> None:
    """Si sumar el uso falla, se descarta solo su savepoint: el turno se persiste y commitea."""
    from app.services.chat import ChatService

    order: list[str] = []
    db = _db(order)
    llm = FakeLlmClient(models=frozenset({"conversacional"}))
    llm.queue_result(_result(100, 20))

    async def _fake_route(_req: object, **kwargs: Any) -> ChatResponse:
        await kwargs["llm_client"].complete(model="conversacional", messages=[])
        return ChatResponse(text="hola!", session_id="s", finish_reason="stop")

    store = MagicMock()
    store.record = AsyncMock(
        side_effect=OperationalError("UPDATE llm_usage_daily", {}, Exception("secreto"))
    )
    turns_store = MagicMock()
    turns_store.list_recent_for_session = AsyncMock(return_value=[])
    persist = AsyncMock(side_effect=lambda *_a, **_k: order.append("persist") or 0)

    service = ChatService(
        db, uuid.uuid4(), llm_client=llm, embedder=MagicMock(), reranker=MagicMock()
    )
    with (
        caplog.at_level(logging.WARNING, logger="app.services.chat"),
        patch("app.services.chat.route", _fake_route),
        patch("app.services.chat.LlmUsageStore", return_value=store),
        patch("app.services.chat.ConversationTurnStore", return_value=turns_store),
        patch.object(ChatService, "_persist_turns", persist),
        patch("app.services.chat.consolidate_turn"),
    ):
        resp = await service.run_turn(
            SimpleNamespace(id=uuid.uuid4()),  # type: ignore[arg-type]
            ChatHttpRequest(text="hola", mode=Mode.VIDA),
        )

    assert resp.text == "hola!"
    assert order == ["usage-begin", "usage-rollback", "persist", "commit"]
    messages = [r.getMessage() for r in caplog.records if r.name == "app.services.chat"]
    assert messages == ["usage record failed: OperationalError"]
    assert "secreto" not in caplog.text
