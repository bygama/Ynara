"""Uso del modelo por usuario y por día contra la DB de tests (integración).

- Un turno de ``/v1/chat`` suma su uso en ``llm_usage_daily`` (todas las llamadas del
  tool loop), y un turno degradado también suma lo que gastó antes de degradar.
- Si sumar el uso falla en la base, el turno responde 200 y persiste sus turnos igual.
- Con el día en el tope, ``/v1/chat`` y ``/v1/chat/stream`` responden 429
  ``daily_limit_reached`` sin crear sesión ni llamar al modelo; el uso de otro día o de
  otro usuario no cuenta.
- ``GET /v1/admin/usage`` devuelve las filas con el tope vigente; sin admin, 401 (lo
  cubre ``test_admin_auth.py``).

Cada test borra los usuarios que sembró (el endpoint commitea; ``ON DELETE CASCADE``
se lleva sesiones, turnos y uso).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.errors import LlmUnavailableError
from app.llm.schemas import CompletionResult, ToolCall
from app.llm.usage import UsageTally
from app.main import app
from app.models.conversation_turn import ConversationTurn
from app.models.llm_usage import LlmUsageDaily
from app.models.session import ChatSession
from app.models.user import User
from app.services.usage import LlmUsageStore, usage_day

pytestmark = pytest.mark.integration


def _completion(
    *,
    text: str = "hola",
    prompt: int = 10,
    completion: int = 5,
    finish_reason: str = "stop",
    tool_calls: list[ToolCall] | None = None,
) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason=finish_reason,
        tool_calls=tool_calls or [],
        prompt_tokens=prompt,
        completion_tokens=completion,
        model_name="org/modelo",
        latency_ms=1.0,
    )


async def _seed_user(session: AsyncSession, *, is_admin: bool = False) -> User:
    user = User(is_admin=is_admin)
    session.add(user)
    await session.flush()
    return user


async def _delete_users(session: AsyncSession, *user_ids: uuid.UUID) -> None:
    for user_id in user_ids:
        await session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user_id)})
    await session.commit()


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _client(db_session: AsyncSession, llm: FakeLlmClient) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _usage_rows(session: AsyncSession, user_id: uuid.UUID) -> list[LlmUsageDaily]:
    return list(
        await session.scalars(select(LlmUsageDaily).where(LlmUsageDaily.user_id == user_id))
    )


async def _spend(
    session: AsyncSession, user_id: uuid.UUID, tokens: int, *, days_ago: int = 0
) -> None:
    """Siembra ``tokens`` de uso (todo entrada) en el día de hoy menos ``days_ago``."""
    tally = UsageTally()
    tally.add_result(_completion(prompt=tokens, completion=0))
    day = usage_day(datetime.now(UTC)) - timedelta(days=days_ago)
    await LlmUsageStore(session).record(user_id=user_id, day=day, tally=tally)
    await session.commit()


# ---------- el turno suma su uso ----------


async def test_chat_turn_records_usage_of_every_call(db_session: AsyncSession) -> None:
    """Modo productividad (agente con tools): una vuelta con tool call + la respuesta final."""
    user = await _seed_user(db_session)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    call = ToolCall(id="c1", name="task.list_tasks", arguments={})
    llm.queue_result(
        _completion(
            text="", prompt=200, completion=20, finish_reason="tool_calls", tool_calls=[call]
        )
    )
    llm.queue_result(_completion(text="listo", prompt=260, completion=30))
    try:
        with patch("app.services.chat.consolidate_turn"):
            async with _client(db_session, llm) as client:
                resp = await client.post(
                    "/v1/chat",
                    json={"text": "qué tengo", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert resp.status_code == 200
        rows = await _usage_rows(db_session, user.id)
        assert len(rows) == 1
        row = rows[0]
        assert row.day == usage_day(datetime.now(UTC))
        assert row.model == "org/modelo"
        assert (row.prompt_tokens, row.completion_tokens, row.calls, row.unknown_calls) == (
            460,
            50,
            2,
            0,
        )
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, user.id)


async def test_degraded_turn_still_records_what_it_spent(db_session: AsyncSession) -> None:
    """La vuelta 2 falla y el turno degrada: la vuelta 1 se cobró y se suma igual."""
    user = await _seed_user(db_session)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    call = ToolCall(id="c1", name="task.list_tasks", arguments={})
    llm.queue_result(
        _completion(
            text="", prompt=300, completion=10, finish_reason="tool_calls", tool_calls=[call]
        )
    )
    llm.queue_error(LlmUnavailableError("caído"))
    try:
        async with _client(db_session, llm) as client:
            resp = await client.post(
                "/v1/chat",
                json={"text": "qué tengo", "mode": "productividad"},
                headers=_bearer(user.id),
            )
        assert resp.status_code == 200
        assert resp.json()["finish_reason"] == "degraded"
        rows = await _usage_rows(db_session, user.id)
        assert [(r.prompt_tokens, r.completion_tokens, r.calls) for r in rows] == [(300, 10, 1)]
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, user.id)


async def test_failed_usage_record_keeps_the_turn(db_session: AsyncSession) -> None:
    """Una sentencia que falla al sumar el uso no aborta la transacción del turno."""
    user = await _seed_user(db_session)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    llm.queue_result(_completion(text="hola!"))

    async def _broken_record(self: LlmUsageStore, **_kwargs: object) -> None:
        await self._session.execute(text("SELECT 1 / 0"))

    try:
        with (
            patch.object(LlmUsageStore, "record", _broken_record),
            patch("app.services.chat.consolidate_turn"),
        ):
            async with _client(db_session, llm) as client:
                resp = await client.post(
                    "/v1/chat", json={"text": "hola", "mode": "vida"}, headers=_bearer(user.id)
                )
        assert resp.status_code == 200
        assert resp.json()["text"] == "hola!"
        turns = await db_session.scalar(
            select(func.count())
            .select_from(ConversationTurn)
            .where(ConversationTurn.user_id == user.id)
        )
        assert turns == 2
        assert await _usage_rows(db_session, user.id) == []
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, user.id)


# ---------- el tope ----------


@pytest.mark.parametrize("path", ["/v1/chat", "/v1/chat/stream"])
async def test_at_the_limit_answers_429_without_session_or_model(
    db_session: AsyncSession, path: str
) -> None:
    user = await _seed_user(db_session)
    await _spend(db_session, user.id, get_settings().chat_daily_token_limit)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    try:
        async with _client(db_session, llm) as client:
            resp = await client.post(
                path, json={"text": "hola", "mode": "vida"}, headers=_bearer(user.id)
            )
        assert resp.status_code == 429
        assert resp.json()["error"] == "daily_limit_reached"
        assert int(resp.headers["Retry-After"]) >= 1
        assert llm.complete_calls == []
        sessions = await db_session.scalar(
            select(func.count()).select_from(ChatSession).where(ChatSession.user_id == user.id)
        )
        assert sessions == 0
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, user.id)


async def test_yesterday_and_other_users_do_not_count(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    other = await _seed_user(db_session)
    limit = get_settings().chat_daily_token_limit
    await _spend(db_session, user.id, limit, days_ago=1)
    await _spend(db_session, other.id, limit)
    await _spend(db_session, user.id, limit - 1)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    llm.queue_result(_completion(text="hola"))
    try:
        async with _client(db_session, llm) as client:
            resp = await client.post(
                "/v1/chat", json={"text": "hola", "mode": "vida"}, headers=_bearer(user.id)
            )
        assert resp.status_code == 200
        assert len(llm.complete_calls) == 1
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, user.id, other.id)


# ---------- admin ----------


async def test_admin_usage_lists_rows_with_the_limit(db_session: AsyncSession) -> None:
    admin = await _seed_user(db_session, is_admin=True)
    user = await _seed_user(db_session)
    await _spend(db_session, user.id, 1234)
    await _spend(db_session, user.id, 99, days_ago=10)
    llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    try:
        async with _client(db_session, llm) as client:
            week = await client.get("/v1/admin/usage", headers=_bearer(admin.id))
            month = await client.get("/v1/admin/usage?days=30", headers=_bearer(admin.id))
            bad = await client.get("/v1/admin/usage?days=0", headers=_bearer(admin.id))
        assert week.status_code == 200
        body = week.json()
        assert body["daily_token_limit"] == get_settings().chat_daily_token_limit
        assert body["timezone"] == "America/Argentina/Buenos_Aires"
        assert body["days"] == 7
        ours = [row for row in body["rows"] if row["user_id"] == str(user.id)]
        assert len(ours) == 1
        assert ours[0]["total_tokens"] == 1234
        assert ours[0]["day"] == usage_day(datetime.now(UTC)).isoformat()
        assert set(ours[0]) == {
            "day",
            "user_id",
            "model",
            "prompt_tokens",
            "completion_tokens",
            "total_tokens",
            "calls",
            "unknown_calls",
            "cost_micros",
            "model_priced",
            "estimated_calls",
            "estimated_cost_micros",
            "uncosted_calls",
            "plan",
        }
        # ``org/modelo`` no tiene precio: sin costo, y dicho.
        assert (ours[0]["cost_micros"], ours[0]["model_priced"]) == (0, False)
        assert (ours[0]["uncosted_calls"], ours[0]["plan"]) == (1, "free")
        assert body["month"]["start"] == usage_day(datetime.now(UTC)).replace(day=1).isoformat()
        assert body["month"] == month.json()["month"]
        month_ours = [r for r in month.json()["rows"] if r["user_id"] == str(user.id)]
        assert len(month_ours) == 2
        assert bad.status_code == 422
    finally:
        app.dependency_overrides.clear()
        await _delete_users(db_session, admin.id, user.id)
