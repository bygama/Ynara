"""``new_session_id``: reintentar el primer mensaje de una charla sin abrir otra sesión.

Si la red se corta antes del 200, el servidor igual guarda el turno y el cliente no sabe en qué
sesión. Con el id que eligió el cliente, el reintento la encuentra. Sin DB: a quién se le
reserva el id y qué responde el endpoint. ``integration``: el ciclo entero y dos pedidos a la
vez, cada uno en su transacción.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from functools import partial
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.v1._chat_stream import CHAT_SESSION_HEADER
from app.api.v1._sessions import (
    SESSION_NOT_FOUND_CODE,
    SessionIdInUseError,
    find_or_reserve_session,
)
from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.schemas import CompletionResult
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.models.session import ChatSession
from app.models.user import User
from app.services.usage import DailyLimitCheck, over_daily_limit

_ENDPOINTS = ["/v1/chat", "/v1/chat/stream"]
_USER, _ID = uuid.UUID(int=1), uuid.UUID(int=2)
_CRISIS_TEXT = "Recordame mañana pagar el alquiler. Aunque capaz mañana ya no estoy"


async def _post(endpoint: str, user_id: uuid.UUID, **payload: object) -> httpx.Response:
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        return await c.post(
            endpoint,
            json={"text": "q1", "mode": "vida", **payload},
            headers={"Authorization": f"Bearer {create_access_token(str(user_id))}"},
        )


def _text(endpoint: str, resp: httpx.Response) -> str:
    """Lo que lee la persona: el ``text`` del JSON o los ``token`` del stream juntos."""
    if endpoint == "/v1/chat":
        return resp.json()["text"]
    data = [json.loads(line[6:]) for line in resp.text.splitlines() if line.startswith("data: ")]
    return "".join(d.get("delta", "") for d in data)


# ---------------------------------------------------------------------------
# Sin DB: a quién se le reserva el id
# ---------------------------------------------------------------------------


def _chat_session(owner: uuid.UUID) -> ChatSession:
    return ChatSession(id=_ID, user_id=owner, mode=Mode.VIDA)


def _db(*found: ChatSession | None, reserved: bool = True) -> MagicMock:
    """``found``: lo que devuelve cada lectura de la sesión."""
    return MagicMock(
        get=AsyncMock(side_effect=found), scalar=AsyncMock(return_value=reserved), add=MagicMock()
    )


async def _find(db: MagicMock) -> uuid.UUID | None:
    return await find_or_reserve_session(db, user_id=_USER, new_session_id=_ID)


async def test_an_existing_session_is_followed_without_reserving() -> None:
    db = _db(_chat_session(_USER))
    assert await _find(db) == _ID
    db.scalar.assert_not_awaited()


async def test_a_missing_session_reserves_the_id() -> None:
    assert await _find(_db(None, None)) is None
    with pytest.raises(SessionIdInUseError):
        await _find(_db(None, reserved=False))


async def test_a_session_created_in_between_is_followed() -> None:
    assert await _find(_db(None, _chat_session(_USER))) == _ID


@pytest.mark.parametrize("before", [(), (None,)], ids=["ya-estaba", "en-el-medio"])
async def test_a_session_of_someone_else_is_the_usual_404(before: tuple[None, ...]) -> None:
    with pytest.raises(HTTPException) as exc:
        await _find(_db(*before, _chat_session(uuid.uuid4())))
    assert exc.value.status_code == 404
    assert exc.value.detail["code"] == SESSION_NOT_FOUND_CODE


# ---------------------------------------------------------------------------
# Sin DB: el endpoint
# ---------------------------------------------------------------------------


@pytest.fixture
def busy() -> Any:
    """Otro turno está creando esa sesión."""
    resolve = AsyncMock(return_value=_chat_session(_USER))
    app.dependency_overrides[get_db] = lambda: MagicMock(get=AsyncMock(return_value=None))
    app.dependency_overrides[get_llm_client] = lambda: FakeLlmClient(models=frozenset())
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker
    under = AsyncMock(return_value=DailyLimitCheck(reached=False, now=datetime.now(UTC)))
    try:
        with (
            patch("app.api.v1.chat.over_daily_limit", under),
            patch("app.api.v1.chat.resolve_chat_session", resolve),
            patch(
                "app.api.v1.chat.find_or_reserve_session",
                AsyncMock(side_effect=SessionIdInUseError),
            ),
        ):
            yield resolve
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("mode", ["vida", "auto"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_while_the_first_turn_is_running_429(
    busy: AsyncMock, endpoint: str, mode: str
) -> None:
    resp = await _post(endpoint, _USER, new_session_id=str(_ID), mode=mode)
    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "5"
    busy.assert_not_awaited()


@pytest.mark.parametrize("mode", ["vida", "auto"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_a_crisis_does_not_wait_for_the_first_turn(
    busy: AsyncMock, endpoint: str, mode: str
) -> None:
    """El protocolo abre otra sesión: el id lo pone el servidor."""
    resp = await _post(endpoint, _USER, new_session_id=str(_ID), mode=mode, text=_CRISIS_TEXT)
    assert resp.status_code == 200
    kwargs = busy.await_args.kwargs
    assert (kwargs["session_id"], kwargs["new_session_id"]) == (None, None)


@pytest.mark.parametrize("mode", ["vida", "auto"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_a_crisis_with_the_id_of_someone_else_still_gets_the_help_lines(
    busy: AsyncMock, endpoint: str, mode: str
) -> None:
    """Ni el 404 ni el id ajeno: la respuesta es la del protocolo."""
    not_yours = AsyncMock(side_effect=HTTPException(status_code=404))
    with patch("app.api.v1.chat.find_or_reserve_session", not_yours):
        resp = await _post(endpoint, _USER, new_session_id=str(_ID), mode=mode, text=_CRISIS_TEXT)
    assert resp.status_code == 200
    not_yours.assert_awaited_once()
    busy.assert_not_awaited()
    assert _text(endpoint, resp) == CRISIS_RESPONSE
    assert str(_ID) not in resp.text


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_both_ids_are_a_422(busy: AsyncMock, endpoint: str) -> None:
    resp = await _post(endpoint, _USER, new_session_id=str(_ID), session_id=str(_ID))
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Contra Postgres: cada pedido en su sesión, como en producción
# ---------------------------------------------------------------------------


class _GatedLlm(FakeLlmClient):
    """Se queda en la primera llamada hasta que se la suelte, con ``gated``."""

    def __init__(self, *answers: str, gated: bool = False) -> None:
        super().__init__(models=frozenset({"conversacional", "agente"}))
        self.started, self.release = asyncio.Event(), asyncio.Event()
        if not gated:
            self.release.set()
        for answer in answers:
            self.queue_result(
                CompletionResult(
                    text=answer,
                    finish_reason="stop",
                    prompt_tokens=10,
                    completion_tokens=5,
                    model_name="org/chat",
                    latency_ms=1.0,
                )
            )

    async def complete(self, *args: Any, **kwargs: Any) -> CompletionResult:
        self.started.set()
        await self.release.wait()
        return await super().complete(*args, **kwargs)


@pytest_asyncio.fixture
async def users(db_engine: AsyncEngine) -> AsyncIterator[tuple[uuid.UUID, uuid.UUID]]:
    """Dos personas, con la app contra la DB de tests. Se borran al final."""

    async def _own_session() -> AsyncIterator[AsyncSession]:
        async with AsyncSession(db_engine, expire_on_commit=False) as session:
            yield session

    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        people = [User(), User()]
        session.add_all(people)
        await session.commit()
    ids = (people[0].id, people[1].id)
    app.dependency_overrides[get_db] = _own_session
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker
    try:
        with (
            patch("app.services.chat.consolidate_turn"),
            # Sin los 5 segundos de espera del turno ocupado.
            patch("app.api.v1.chat.over_daily_limit", partial(over_daily_limit, wait_seconds=0)),
        ):
            yield ids
    finally:
        app.dependency_overrides.clear()
        async with AsyncSession(db_engine) as session:
            await session.execute(delete(User).where(User.id.in_(ids)))
            await session.commit()


async def _talks(engine: AsyncEngine, user_id: uuid.UUID) -> dict[uuid.UUID, list[str]]:
    """Las sesiones de la persona con sus mensajes."""
    async with AsyncSession(engine) as session:
        ids = (
            await session.scalars(select(ChatSession.id).where(ChatSession.user_id == user_id))
        ).all()
        store = ConversationTurnStore(session, user_id)
        return {sid: [t.content for t in await store.list_for_session(sid)] for sid in ids}


@pytest.mark.integration
@pytest.mark.parametrize("mode", ["vida", "auto"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_the_retry_replaces_in_the_same_session(
    db_engine: AsyncEngine, users: tuple[uuid.UUID, uuid.UUID], endpoint: str, mode: str
) -> None:
    user_id, new_id = users[0], uuid.uuid4()
    # Con ``auto``, la primera respuesta es la del clasificador.
    first = ["vida", "r1"] if mode == "auto" else ["r1"]
    # El primero también va con ``replace_stopped``: sin sesión todavía, es un turno normal.
    for answers in (first, ["r1 nueva"]):
        llm = _GatedLlm(*answers)
        app.dependency_overrides[get_llm_client] = lambda llm=llm: llm
        resp = await _post(
            endpoint, user_id, new_session_id=str(new_id), replace_stopped=True, mode=mode
        )
        assert resp.status_code == 200
        if endpoint == "/v1/chat":
            assert resp.json()["session_id"] == str(new_id)
        else:
            assert resp.headers[CHAT_SESSION_HEADER] == str(new_id)
            assert f'"session_id": "{new_id}"' in resp.text
        assert await _talks(db_engine, user_id) == {new_id: ["q1", answers[-1]]}


@pytest.mark.integration
async def test_two_requests_at_once_with_the_same_id(
    db_engine: AsyncEngine, users: tuple[uuid.UUID, uuid.UUID]
) -> None:
    user_id, other_id = users
    new_id = str(uuid.uuid4())
    llm = _GatedLlm("r1", "r1 nueva", gated=True)
    app.dependency_overrides[get_llm_client] = lambda: llm

    async with asyncio.timeout(30), asyncio.TaskGroup() as group:
        first = group.create_task(_post("/v1/chat", user_id, new_session_id=new_id))
        await llm.started.wait()

        # La sesión se está creando: ni 500 ni quedarse esperando al modelo.
        retry = await _post("/v1/chat", user_id, new_session_id=new_id, replace_stopped=True)
        assert retry.status_code == 429
        # Otra persona no comparte el lock del turno: la frena la reserva del id.
        stranger = await _post("/v1/chat", other_id, new_session_id=new_id)
        assert stranger.status_code == 429
        crisis = await _post("/v1/chat", user_id, new_session_id=new_id, text=_CRISIS_TEXT)
        assert crisis.status_code == 200
        assert crisis.json()["text"] == CRISIS_RESPONSE
        crisis_id = crisis.json()["session_id"]
        assert crisis_id != new_id
        llm.release.set()

    assert first.result().json()["session_id"] == new_id
    stranger = await _post("/v1/chat", other_id, new_session_id=new_id)
    assert stranger.status_code == 404
    assert stranger.json()["detail"]["code"] == SESSION_NOT_FOUND_CODE
    assert await _talks(db_engine, other_id) == {}
    in_crisis = await _post("/v1/chat", other_id, new_session_id=new_id, text=_CRISIS_TEXT)
    assert in_crisis.status_code == 200
    assert in_crisis.json()["text"] == CRISIS_RESPONSE
    assert in_crisis.json()["session_id"] != new_id
    assert await _talks(db_engine, other_id) == {}

    retry = await _post("/v1/chat", user_id, new_session_id=new_id, replace_stopped=True)
    assert retry.status_code == 200
    assert await _talks(db_engine, user_id) == {
        uuid.UUID(new_id): ["q1", "r1 nueva"],
        uuid.UUID(crisis_id): [_CRISIS_TEXT, CRISIS_RESPONSE],
    }
