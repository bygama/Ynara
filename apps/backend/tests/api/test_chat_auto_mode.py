"""Tests E2E de ``mode: "auto"`` en ``POST /v1/chat`` y ``POST /v1/chat/stream`` (ADR-035).

``integration``: tocan la DB de tests dedicada (el endpoint commitea). El modelo es un
``FakeLlmClient`` programado: la primera respuesta encolada es la del clasificador y la
segunda la del turno. Cubre:

- el modo elegido responde y viaja en ``mode`` (JSON) y en el ``done`` (SSE);
- la pista del modo de la sesión y la continuación en la misma sesión;
- un cambio de modo abre otra sesión en vez del 409 (D5);
- el respaldo ante una respuesta inválida o un error, sin fallar el turno;
- la crisis va a Bienestar sin llamar al modelo (D3);
- la sesión ajena da 404 antes del clasificador;
- los tokens del clasificador cuentan en el uso del día;
- el modo explícito sigue igual (sin clasificar, 409 ante otro modo).
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.errors import LlmUnavailableError
from app.llm.mode_classifier import CLASSIFIER_MAX_TOKENS
from app.llm.schemas import CompletionResult
from app.main import app
from app.models.llm_usage import LlmUsageDaily
from app.models.session import ChatSession
from app.models.user import User

pytestmark = pytest.mark.integration

_ENDPOINTS = ["/v1/chat", "/v1/chat/stream"]


def _completion(text: str, *, model_name: str = "org/chat") -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="stop",
        prompt_tokens=10,
        completion_tokens=5,
        model_name=model_name,
        latency_ms=1.0,
    )


def _fake(*answers: CompletionResult | BaseException) -> FakeLlmClient:
    fake = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    for answer in answers:
        if isinstance(answer, BaseException):
            fake.queue_error(answer)
        else:
            fake.queue_result(answer)
    return fake


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _delete_user(session: AsyncSession, user_id: uuid.UUID) -> None:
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


def _parse_sse(raw: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in raw.replace("\r\n", "\n").split("\n\n"):
        name, data = None, None
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data = json.loads(line[len("data:") :].strip())
        if name is not None and data is not None:
            events.append((name, data))
    return events


async def _post(
    db_session: AsyncSession,
    llm: FakeLlmClient,
    endpoint: str,
    user_id: uuid.UUID,
    payload: dict[str, object],
) -> tuple[int, dict]:
    """Postea y devuelve ``(status, cuerpo)``: el JSON o, en el stream, ``done`` + texto."""
    try:
        with patch("app.services.chat.consolidate_turn"):
            async with _client(db_session, llm) as client:
                resp = await client.post(endpoint, json=payload, headers=_bearer(user_id))
    finally:
        app.dependency_overrides.clear()
    if resp.status_code != 200 or endpoint == "/v1/chat":
        return resp.status_code, resp.json()
    events = _parse_sse(resp.text)
    assert events[-1][0] == "done"
    deltas = "".join(data["delta"] for name, data in events if name == "token")
    return 200, {**events[-1][1], "text": deltas}


# ---------------------------------------------------------------------------
# El modo elegido responde y viaja en la respuesta
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_auto_answers_in_the_classified_mode(db_session: AsyncSession, endpoint: str) -> None:
    user = await _seed_user(db_session)
    llm = _fake(_completion("estudio"), _completion("Te lo explico."))
    try:
        status, body = await _post(
            db_session, llm, endpoint, user.id, {"text": "explicame derivadas", "mode": "auto"}
        )

        assert status == 200
        assert body["mode"] == "estudio"
        assert body["text"] == "Te lo explico."
        cs = await db_session.get(ChatSession, uuid.UUID(body["session_id"]))
        assert cs is not None
        assert cs.mode is Mode.ESTUDIO

        classifier_call, turn_call = llm.complete_calls
        assert classifier_call["model"] == "conversacional"
        assert classifier_call["thinking"] is False
        assert classifier_call["tools"] is None
        assert "Modo anterior: ninguno" in classifier_call["messages"][-1].content  # type: ignore[index]
        assert turn_call["model"] == "conversacional"
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_explicit_mode_is_not_classified_and_is_echoed(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    llm = _fake(_completion("hola!"))
    try:
        status, body = await _post(
            db_session, llm, endpoint, user.id, {"text": "hola", "mode": "vida"}
        )

        assert status == 200
        assert body["mode"] == "vida"
        assert len(llm.complete_calls) == 1
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# Sesiones: pista, continuación y cambio de modo
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_same_mode_continues_the_session_with_the_hint(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("estudio"), _completion("Las derivadas miden cambio.")),
            endpoint,
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )
        llm = _fake(_completion("estudio"), _completion("Porque..."))
        status, second = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "¿y eso?", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 200
        assert second["session_id"] == first["session_id"]
        assert second["mode"] == "estudio"
        hint = llm.complete_calls[0]["messages"][-1].content  # type: ignore[index]
        assert "Modo anterior: estudio" in hint
        # El turno ve el historial de la sesión (system fijo + variable + 2 previos + actual).
        turn_messages = llm.complete_calls[1]["messages"]
        assert any(m.content == "explicame derivadas" for m in turn_messages)  # type: ignore[attr-defined, union-attr]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_mode_change_opens_a_new_session_instead_of_409(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("estudio"), _completion("Te explico.")),
            endpoint,
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )
        with patch("app.services.chat.consolidate_turn"):
            status, second = await _post(
                db_session,
                _fake(_completion("productividad"), _completion("Listo.", model_name="org/a")),
                endpoint,
                user.id,
                {
                    "text": "agendame el parcial el viernes",
                    "mode": "auto",
                    "session_id": first["session_id"],
                },
            )

        assert status == 200
        assert second["mode"] == "productividad"
        assert second["session_id"] != first["session_id"]
        new = await db_session.get(ChatSession, uuid.UUID(second["session_id"]))
        old = await db_session.get(ChatSession, uuid.UUID(first["session_id"]))
        assert new is not None
        assert new.mode is Mode.PRODUCTIVIDAD
        assert old is not None
        assert old.mode is Mode.ESTUDIO
    finally:
        await _delete_user(db_session, user.id)


async def test_explicit_mode_mismatch_still_gives_409(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("estudio"), _completion("Te explico.")),
            "/v1/chat",
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )
        status, _ = await _post(
            db_session,
            _fake(),
            "/v1/chat",
            user.id,
            {"text": "hola", "mode": "vida", "session_id": first["session_id"]},
        )

        assert status == 409
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_someone_elses_session_is_404_before_the_classifier(
    db_session: AsyncSession, endpoint: str
) -> None:
    owner = await _seed_user(db_session)
    other = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("vida"), _completion("Hola.")),
            endpoint,
            owner.id,
            {"text": "hola", "mode": "auto"},
        )
        llm = _fake()
        status, _ = await _post(
            db_session,
            llm,
            endpoint,
            other.id,
            {"text": "hola", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 404
        assert llm.complete_calls == []
    finally:
        await _delete_user(db_session, owner.id)
        await _delete_user(db_session, other.id)


# ---------------------------------------------------------------------------
# Respaldo: el clasificador nunca falla el turno
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_invalid_answer_falls_back_to_the_session_mode(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("estudio"), _completion("Te explico.")),
            endpoint,
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )
        status, second = await _post(
            db_session,
            _fake(_completion("no sé, capaz vida"), _completion("Sigo.")),
            endpoint,
            user.id,
            {"text": "dale", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 200
        assert second["mode"] == "estudio"
        assert second["session_id"] == first["session_id"]
        assert second["text"] == "Sigo."
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_classifier_error_without_session_falls_back_to_vida(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        status, body = await _post(
            db_session,
            _fake(LlmUnavailableError("caído"), _completion("Hola, ¿cómo va?")),
            endpoint,
            user.id,
            {"text": "hola", "mode": "auto"},
        )

        assert status == 200
        assert body["mode"] == "vida"
        assert body["text"] == "Hola, ¿cómo va?"
    finally:
        await _delete_user(db_session, user.id)


async def test_classifier_tokens_count_in_the_daily_usage(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        await _post(
            db_session,
            _fake(_completion("vida"), _completion("Hola.")),
            "/v1/chat",
            user.id,
            {"text": "hola", "mode": "auto"},
        )

        rows = list(
            await db_session.scalars(select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id))
        )
        assert [(r.model, r.calls, r.prompt_tokens, r.completion_tokens) for r in rows] == [
            ("org/chat", 2, 20, 10)
        ]
        assert CLASSIFIER_MAX_TOKENS <= 16
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# Crisis: Bienestar sin modelo
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_crisis_goes_to_bienestar_without_calling_the_model(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("productividad"), _completion("Listo.", model_name="org/a")),
            endpoint,
            user.id,
            {"text": "agendame el dentista", "mode": "auto"},
        )
        llm = _fake()
        status, body = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {
                "text": "no doy más, quiero matarme",
                "mode": "auto",
                "session_id": first["session_id"],
            },
        )

        assert status == 200
        assert body["mode"] == "bienestar"
        assert body["text"] == CRISIS_RESPONSE
        assert llm.complete_calls == []
        cs = await db_session.get(ChatSession, uuid.UUID(body["session_id"]))
        assert cs is not None
        assert cs.mode is Mode.BIENESTAR
        assert body["session_id"] != first["session_id"]
    finally:
        await _delete_user(db_session, user.id)


async def test_unknown_mode_is_still_422(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        status, _ = await _post(
            db_session, _fake(), "/v1/chat", user.id, {"text": "hola", "mode": "automatico"}
        )
        assert status == 422
    finally:
        await _delete_user(db_session, user.id)
