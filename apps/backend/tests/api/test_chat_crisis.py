"""Tests del protocolo de crisis en ``POST /v1/chat`` y ``POST /v1/chat/stream``.

Dos grupos:

- **Sin DB** (corren siempre): el stack HTTP completo con dobles. ``get_db`` devuelve
  una sesión doble, ``resolve_chat_session`` y ``ConversationTurnStore`` se parchean.
  Cubren los cinco modos en los dos endpoints.
- **``integration``** (DB de tests, como ``test_chat_turns.py``): los turnos quedan
  cifrados en ``conversation_turns`` y un modismo sí llega al modelo.

En los dos, el ``FakeLlmClient`` no tiene respuestas programadas: si el turno de crisis
llamara al modelo, el fake levantaría.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import HTTPException
from httpx import ASGITransport
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.schemas import CompletionResult
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.models.conversation_turn import ConversationTurn
from app.models.user import User
from app.services.usage import DailyLimitCheck
from tests.api.test_chat_stream import _deltas, _parse_sse
from tests.services.test_chat_crisis import _session, _store

_CRISIS_TEXT = "Recordame mañana pagar el alquiler. Aunque capaz mañana ya no estoy"


_UNDER_LIMIT = DailyLimitCheck(reached=False, now=datetime.now(UTC))
_AT_LIMIT = DailyLimitCheck(reached=True, now=datetime.now(UTC))


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _fake_llm() -> FakeLlmClient:
    return FakeLlmClient(models=frozenset({"conversacional", "agente"}))


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _check_stream(raw: str, *, session_id: str, mode: Mode) -> None:
    events = _parse_sse(raw)
    names = [name for name, _ in events]
    assert "reasoning" not in names
    assert "error" not in names
    assert names[-1] == "done"
    assert "".join(_deltas(events)) == CRISIS_RESPONSE
    done = events[-1][1]
    assert done == {
        "session_id": session_id,
        "actions": [],
        "finish_reason": "stop",
        "mode": mode.value,
        # El protocolo no lee la memoria: sin referencias (B8).
        "memory_refs": [],
    }


# ---------------------------------------------------------------------------
# Sin DB: los cinco modos en los dos endpoints
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
@pytest.mark.parametrize("mode", list(Mode))
async def test_crisis_gets_the_protocol_in_every_mode_and_endpoint(
    mode: Mode, endpoint: str
) -> None:
    session = _session()
    store = _store()
    llm = _fake_llm()
    embedder = MagicMock()
    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()
    chat_session.mode = mode

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: embedder
    app.dependency_overrides[get_reranker] = FakeReranker
    resolve = AsyncMock(return_value=chat_session)
    try:
        with (
            patch("app.api.v1.chat.resolve_chat_session", new=resolve),
            patch("app.services.chat.ConversationTurnStore", return_value=store),
            patch("app.services.chat.consolidate_turn") as consolidate,
        ):
            async with _client() as client:
                resp = await client.post(
                    endpoint,
                    json={"text": _CRISIS_TEXT, "mode": mode.value},
                    headers=_bearer(uuid.uuid4()),
                )
    finally:
        app.dependency_overrides.clear()

    # Una sesión abierta en otro modo no da 409: la crisis queda en el modo vigente.
    assert resolve.await_args.kwargs["allow_mode_mismatch"] is True

    assert resp.status_code == 200
    if endpoint == "/v1/chat":
        assert resp.json() == {
            "text": CRISIS_RESPONSE,
            "actions": [],
            "session_id": str(chat_session.id),
            "finish_reason": "stop",
            "mode": mode.value,
        }
    else:
        assert resp.headers["content-type"].startswith("text/event-stream")
        _check_stream(resp.text, session_id=str(chat_session.id), mode=mode)

    assert llm.complete_calls == []
    assert llm.stream_calls == []
    assert embedder.mock_calls == []
    assert [call.args[0].role for call in store.add.await_args_list] == [
        TurnRole.USER,
        TurnRole.MODEL,
    ]
    consolidate.delay.assert_not_called()


class _ExpiringChatSession:
    """``ChatSession`` doble: después del rollback, leer el id falla como con la base caída."""

    def __init__(self) -> None:
        self._id = uuid.uuid4()
        self.expired = False
        self.mode = Mode.VIDA

    @property
    def id(self) -> uuid.UUID:
        if self.expired:
            raise OperationalError("refresh", {}, Exception("base caída"))
        return self._id


@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_crisis_answers_even_if_the_db_fails(endpoint: str) -> None:
    """Commit y rollback fallan: las líneas salen igual, con el id leído antes."""
    session = _session()
    chat_session = _ExpiringChatSession()
    expected_id = str(chat_session.id)
    llm = _fake_llm()
    embedder = MagicMock()

    async def _rollback() -> None:
        chat_session.expired = True
        raise OperationalError("rollback", {}, Exception("base caída"))

    session.commit = AsyncMock(side_effect=OperationalError("commit", {}, Exception("caída")))
    session.rollback = AsyncMock(side_effect=_rollback)

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: embedder
    app.dependency_overrides[get_reranker] = FakeReranker
    try:
        with (
            patch("app.api.v1.chat.resolve_chat_session", new=AsyncMock(return_value=chat_session)),
            patch("app.services.chat.ConversationTurnStore", return_value=_store()),
            patch("app.services.chat.consolidate_turn"),
        ):
            async with _client() as client:
                resp = await client.post(
                    endpoint,
                    json={"text": "me quiero matar", "mode": "vida"},
                    headers=_bearer(uuid.uuid4()),
                )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    assert chat_session.expired
    if endpoint == "/v1/chat":
        assert resp.json()["text"] == CRISIS_RESPONSE
        assert resp.json()["session_id"] == expected_id
    else:
        _check_stream(resp.text, session_id=expected_id, mode=Mode.VIDA)


async def _post_with_failing_resolve(
    endpoint: str, body: dict[str, object], error: Exception
) -> tuple[httpx.Response, MagicMock, FakeLlmClient]:
    session = _session()
    session.rollback = AsyncMock()
    llm = _fake_llm()
    embedder = MagicMock()

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: embedder
    app.dependency_overrides[get_reranker] = FakeReranker
    try:
        with (
            patch("app.api.v1.chat.resolve_chat_session", new=AsyncMock(side_effect=error)),
            # Sin señal se consulta el tope antes de resolver la sesión: acá, por debajo.
            patch("app.api.v1.chat.over_daily_limit", new=AsyncMock(return_value=_UNDER_LIMIT)),
        ):
            async with _client() as client:
                resp = await client.post(endpoint, json=body, headers=_bearer(uuid.uuid4()))
    finally:
        app.dependency_overrides.clear()
    return resp, session, llm


def _crisis_text(resp: httpx.Response, endpoint: str) -> tuple[str, str]:
    if endpoint == "/v1/chat":
        return resp.json()["text"], resp.json()["session_id"]
    events = _parse_sse(resp.text)
    return "".join(_deltas(events)), events[-1][1]["session_id"]


@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_crisis_answers_even_if_resolving_the_session_fails(endpoint: str) -> None:
    """La base cae antes del turno: el detector corre antes y las líneas salen igual."""
    session_id = uuid.uuid4()
    resp, session, llm = await _post_with_failing_resolve(
        endpoint,
        {"text": "me quiero matar", "mode": "vida", "session_id": str(session_id)},
        OperationalError("select", {}, Exception("base caída")),
    )

    assert resp.status_code == 200
    assert _crisis_text(resp, endpoint) == (CRISIS_RESPONSE, str(session_id))
    session.rollback.assert_awaited_once()
    assert llm.complete_calls == []


@pytest.mark.parametrize(
    "error",
    [
        HTTPException(status_code=404, detail="sesion no encontrada"),
        HTTPException(status_code=409, detail="no se puede cambiar de modo"),
    ],
)
@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_crisis_answers_instead_of_a_404_or_409(endpoint: str, error: HTTPException) -> None:
    """Sin ``session_id`` del cliente, el fallback inventa uno (no queda guardado)."""
    resp, _, _ = await _post_with_failing_resolve(
        endpoint, {"text": "me quiero matar", "mode": "vida"}, error
    )

    assert resp.status_code == 200
    text, session_id = _crisis_text(resp, endpoint)
    assert text == CRISIS_RESPONSE
    assert uuid.UUID(session_id)


@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_without_a_signal_a_failing_resolve_still_errors(endpoint: str) -> None:
    """El camino de siempre no cambia: sin señal, el 409 llega al cliente."""
    resp, _, _ = await _post_with_failing_resolve(
        endpoint,
        {"text": "hola", "mode": "vida"},
        HTTPException(status_code=409, detail="no se puede cambiar de modo"),
    )
    assert resp.status_code == 409


# ---------------------------------------------------------------------------
# Sin DB: el tope diario no frena el protocolo
# ---------------------------------------------------------------------------


async def _post_with_daily_limit(
    endpoint: str, text_in: str, over: AsyncMock
) -> tuple[httpx.Response, AsyncMock, FakeLlmClient, uuid.UUID]:
    """Un turno con el chequeo del tope reemplazado por ``over``."""
    session = _session()
    store = _store()
    llm = _fake_llm()
    chat_session = MagicMock()
    chat_session.id = uuid.uuid4()
    chat_session.mode = Mode.VIDA
    resolve = AsyncMock(return_value=chat_session)

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = lambda: MagicMock()
    app.dependency_overrides[get_reranker] = FakeReranker
    try:
        with (
            patch("app.api.v1.chat.resolve_chat_session", new=resolve),
            patch("app.api.v1.chat.over_daily_limit", new=over),
            patch("app.services.chat.ConversationTurnStore", return_value=store),
            patch("app.services.chat.consolidate_turn"),
        ):
            async with _client() as client:
                resp = await client.post(
                    endpoint,
                    json={"text": text_in, "mode": "vida"},
                    headers=_bearer(uuid.uuid4()),
                )
    finally:
        app.dependency_overrides.clear()
    return resp, resolve, llm, chat_session.id


@pytest.mark.parametrize(
    "over",
    [
        pytest.param(lambda: AsyncMock(return_value=_AT_LIMIT), id="en-el-tope"),
        pytest.param(
            lambda: AsyncMock(side_effect=OperationalError("select", {}, Exception("caída"))),
            id="base-caida",
        ),
    ],
)
@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_crisis_skips_the_daily_limit(endpoint: str, over: Any) -> None:
    """Con señal, el tope no se consulta: ni el 429 ni una base caída frenan las líneas."""
    check = over()
    resp, _resolve, llm, session_id = await _post_with_daily_limit(endpoint, _CRISIS_TEXT, check)

    assert resp.status_code == 200
    assert _crisis_text(resp, endpoint) == (CRISIS_RESPONSE, str(session_id))
    check.assert_not_awaited()
    assert llm.complete_calls == []


@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_without_a_signal_the_daily_limit_answers_429(endpoint: str) -> None:
    """Sin señal, el tope corta antes de resolver la sesión y de llamar al modelo."""
    check = AsyncMock(return_value=_AT_LIMIT)
    resp, resolve, llm, _session_id = await _post_with_daily_limit(endpoint, "hola", check)

    assert resp.status_code == 429
    assert resp.json()["error"] == "daily_limit_reached"
    check.assert_awaited_once()
    resolve.assert_not_awaited()
    assert llm.complete_calls == []


# ---------------------------------------------------------------------------
# Integration: DB real
# ---------------------------------------------------------------------------


def _completion(text_out: str) -> CompletionResult:
    return CompletionResult(
        text=text_out,
        finish_reason="stop",
        tool_calls=[],
        prompt_tokens=10,
        completion_tokens=5,
        model_name="org/chat",
        latency_ms=42.0,
    )


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _delete_user(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user_id)})
    await session.commit()


def _use_db(db_session: AsyncSession, llm: FakeLlmClient) -> None:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", ["/v1/chat", "/v1/chat/stream"])
async def test_crisis_turns_are_persisted_encrypted(
    db_session: AsyncSession, endpoint: str
) -> None:
    """Productividad escribe memoria: el turno de crisis igual no se consolida."""
    user = await _seed_user(db_session)
    llm = _fake_llm()
    _use_db(db_session, llm)
    try:
        with patch("app.services.chat.consolidate_turn") as consolidate:
            async with _client() as client:
                resp = await client.post(
                    endpoint,
                    json={"text": _CRISIS_TEXT, "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert resp.status_code == 200
        if endpoint == "/v1/chat":
            body = resp.json()
            assert body["text"] == CRISIS_RESPONSE
            session_id = body["session_id"]
        else:
            session_id = _parse_sse(resp.text)[-1][1]["session_id"]
            _check_stream(resp.text, session_id=session_id, mode=Mode.PRODUCTIVIDAD)

        assert llm.complete_calls == []
        consolidate.delay.assert_not_called()
        # En la columna, cifrado: el texto del usuario no aparece en claro.
        raw = (
            (
                await db_session.execute(
                    select(ConversationTurn.content)
                    .where(ConversationTurn.session_id == uuid.UUID(session_id))
                    .order_by(ConversationTurn.seq.asc())
                )
            )
            .scalars()
            .all()
        )
        assert len(raw) == 2
        assert all(isinstance(blob, bytes) for blob in raw)
        assert _CRISIS_TEXT.encode() not in raw[0]
        # Descifrado por el store: los dos turnos, en orden.
        turns = await ConversationTurnStore(db_session, user.id).list_for_session(
            uuid.UUID(session_id)
        )
        assert [(t.seq, t.role, t.content) for t in turns] == [
            (0, TurnRole.USER, _CRISIS_TEXT),
            (1, TurnRole.MODEL, CRISIS_RESPONSE),
        ]
    finally:
        app.dependency_overrides.clear()
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_idiom_reaches_the_model(db_session: AsyncSession) -> None:
    """«Me muero de risa» no es crisis: responde el modelo."""
    user = await _seed_user(db_session)
    llm = _fake_llm()
    llm.queue_result(_completion("jaja, ¿qué video?"))
    _use_db(db_session, llm)
    try:
        async with _client() as client:
            resp = await client.post(
                "/v1/chat",
                json={"text": "me muero de risa con el video", "mode": "vida"},
                headers=_bearer(user.id),
            )
        assert resp.status_code == 200
        assert resp.json()["text"] == "jaja, ¿qué video?"
        assert len(llm.complete_calls) == 1
    finally:
        app.dependency_overrides.clear()
        await _delete_user(db_session, user.id)
