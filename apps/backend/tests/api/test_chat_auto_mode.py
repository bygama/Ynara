"""Tests E2E de ``mode: "auto"`` en ``POST /v1/chat`` y ``POST /v1/chat/stream`` (ADR-035).

``integration``: tocan la DB de tests dedicada (el endpoint commitea). El modelo es un
``FakeLlmClient`` programado: la primera respuesta encolada es la del clasificador y la
segunda la del turno. Salvo la última sección, corren con ``MODE_CLASSIFIER_ENABLED``
prendido (fixture autouse); la opción está prendida por default (nota de D7). Cubre:

- el modo elegido responde y viaja en ``mode`` (JSON) y en el ``done`` (SSE);
- la pista del modo de la sesión y la continuación en la misma sesión;
- un cambio de modo abre otra sesión en vez del 409 (D5);
- el respaldo ante una respuesta inválida o un error, sin fallar el turno;
- la crisis va a Bienestar sin llamar al modelo (D3);
- la sesión ajena da 404 antes del clasificador;
- los tokens del clasificador cuentan en el uso del día;
- el modo explícito sigue igual (sin clasificar, 409 ante otro modo);
- después de una crisis (la respuesta fija o una del modelo con una línea de ayuda),
  ``auto`` sigue en el modo de la sesión sin clasificar hasta que la conversación
  termina o queda inactiva; un Bienestar sin crisis puede pasar a otro modo (ADR-038 D1);
- un cambio de modo lleva los últimos 3 intercambios, nunca desde ni hacia Bienestar,
  desde una conversación terminada o inactiva ni desde una que tuvo una crisis (ADR-038 D2);
- con el clasificador apagado: el modo de la sesión o Vida sin llamar al modelo para
  clasificar, y la crisis igual a Bienestar;
- el 200 del stream dice en una cabecera la sesión donde queda el turno, también en un
  chat nuevo, en un cambio de modo y en una crisis (#634).
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1 import chat as chat_router
from app.api.v1._chat_stream import CHAT_SESSION_HEADER
from app.api.v1._sessions import SESSION_NOT_FOUND_CODE
from app.core.config import get_settings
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
from app.services.chat import ChatService

pytestmark = pytest.mark.integration

_ENDPOINTS = ["/v1/chat", "/v1/chat/stream"]


def _set_classifier(monkeypatch: pytest.MonkeyPatch, *, enabled: bool) -> None:
    settings = get_settings().model_copy(update={"mode_classifier_enabled": enabled})
    monkeypatch.setattr(chat_router, "get_settings", lambda: settings)


@pytest.fixture(autouse=True)
def _classifier_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """Prende el clasificador para el router del chat; los tests de apagado lo pisan."""
    _set_classifier(monkeypatch, enabled=True)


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


def _model_calls(fake: FakeLlmClient) -> list[dict[str, object]]:
    """Las llamadas al modelo en orden: el clasificador y después el turno.

    El clasificador va siempre por ``complete``; el turno, por ``complete`` en ``/chat``
    y por ``stream`` en ``/chat/stream`` (streaming real, #598). El clasificador corre
    antes del turno, así que juntar las dos listas conserva el orden.
    """
    return [*fake.complete_calls, *fake.stream_calls]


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

        classifier_call, turn_call = _model_calls(llm)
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
        assert len(_model_calls(llm)) == 1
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
        hint = _model_calls(llm)[0]["messages"][-1].content  # type: ignore[index]
        assert "Modo anterior: estudio" in hint
        # El turno ve el historial de la sesión (system fijo + variable + 2 previos + actual).
        turn_messages = _model_calls(llm)[1]["messages"]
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
        status, body = await _post(
            db_session,
            llm,
            endpoint,
            other.id,
            {"text": "hola", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 404
        # El mismo 404 con código que el de ``resolve_chat_session`` (#634).
        assert body["detail"]["code"] == SESSION_NOT_FOUND_CODE
        assert _model_calls(llm) == []
    finally:
        await _delete_user(db_session, owner.id)
        await _delete_user(db_session, other.id)


# ---------------------------------------------------------------------------
# La sesión resuelta viaja en la cabecera del 200 del stream (#634)
# ---------------------------------------------------------------------------


async def _stream(
    db_session: AsyncSession, llm: FakeLlmClient, user_id: uuid.UUID, payload: dict[str, object]
) -> tuple[str | None, dict]:
    """Postea al stream y devuelve ``(cabecera de la sesión, data del done)``."""
    try:
        with patch("app.services.chat.consolidate_turn"):
            async with _client(db_session, llm) as client:
                resp = await client.post("/v1/chat/stream", json=payload, headers=_bearer(user_id))
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    assert events[-1][0] == "done"
    return resp.headers.get(CHAT_SESSION_HEADER), events[-1][1]


async def test_a_new_chat_gets_its_session_in_the_header(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        header, done = await _stream(
            db_session,
            _fake(_completion("estudio"), _completion("Te explico.")),
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )

        assert header is not None
        assert header == done["session_id"]
        assert await db_session.get(ChatSession, uuid.UUID(header)) is not None
    finally:
        await _delete_user(db_session, user.id)


async def test_a_mode_change_sends_the_new_session_in_the_header(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _stream(
            db_session,
            _fake(_completion("estudio"), _completion("Te explico.")),
            user.id,
            {"text": "explicame derivadas", "mode": "auto"},
        )
        header, done = await _stream(
            db_session,
            _fake(_completion("productividad"), _completion("Listo.", model_name="org/a")),
            user.id,
            {
                "text": "agendame el parcial el viernes",
                "mode": "auto",
                "session_id": first["session_id"],
            },
        )

        # La cabecera dice la sesión que abrió el cambio de modo, no la del pedido.
        assert header == done["session_id"]
        assert header != first["session_id"]
    finally:
        await _delete_user(db_session, user.id)


async def test_a_crisis_turn_also_sends_its_session_in_the_header(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        header, done = await _stream(
            db_session, _fake(), user.id, {"text": "no doy más, quiero matarme", "mode": "auto"}
        )

        assert header == done["session_id"]
    finally:
        await _delete_user(db_session, user.id)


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
        assert _model_calls(llm) == []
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


# ---------------------------------------------------------------------------
# Después de una crisis, la conversación sigue en Bienestar (ADR-038 D1)
# ---------------------------------------------------------------------------


async def _end_session(db_session: AsyncSession, session_id: str, how: str) -> None:
    """Cierra la sesión (``ended_at``) o la deja inactiva (último turno de hace 2 horas)."""
    if how == "closed":
        stmt = text("UPDATE sessions SET ended_at = now() WHERE id = :sid")
    else:
        stmt = text(
            "UPDATE conversation_turns SET created_at = now() - interval '2 hours' "
            "WHERE session_id = :sid"
        )
    await db_session.execute(stmt, {"sid": session_id})
    await db_session.commit()


async def _crisis_session(db_session: AsyncSession, user_id: uuid.UUID, endpoint: str) -> str:
    """Una conversación ``auto`` que entró a Bienestar por una crisis; devuelve su id."""
    _, body = await _post(
        db_session,
        _fake(),
        endpoint,
        user_id,
        {"text": "no doy más, quiero matarme", "mode": "auto"},
    )
    assert body["mode"] == "bienestar"
    return str(body["session_id"])


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_after_a_crisis_auto_stays_in_bienestar_without_classifying(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        crisis_id = await _crisis_session(db_session, user.id, endpoint)
        for text in ("gracias", "¿me recomendás una peli?"):
            # Una sola respuesta encolada: si el clasificador corriera, se la comería él.
            llm = _fake(_completion("Acá estoy."))
            status, body = await _post(
                db_session,
                llm,
                endpoint,
                user.id,
                {"text": text, "mode": "auto", "session_id": crisis_id},
            )

            assert status == 200
            assert body["mode"] == "bienestar"
            assert body["session_id"] == crisis_id
            assert body["text"] == "Acá estoy."
            assert len(_model_calls(llm)) == 1
    finally:
        await _delete_user(db_session, user.id)


async def test_bienestar_without_a_crisis_can_move_on(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("bienestar"), _completion("Te escucho.")),
            "/v1/chat",
            user.id,
            {"text": "estoy medio bajón", "mode": "auto"},
        )
        status, second = await _post(
            db_session,
            _fake(_completion("vida"), _completion("Mirá esta.")),
            "/v1/chat",
            user.id,
            {"text": "recomendame una peli", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 200
        assert first["mode"] == "bienestar"
        assert second["mode"] == "vida"
        assert second["session_id"] != first["session_id"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("how", ["closed", "idle"])
async def test_crisis_stickiness_ends_with_the_conversation(
    db_session: AsyncSession, how: str
) -> None:
    user = await _seed_user(db_session)
    try:
        crisis_id = await _crisis_session(db_session, user.id, "/v1/chat")
        await _end_session(db_session, crisis_id, how)

        llm = _fake(_completion("vida"), _completion("Mirá esta."))
        status, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "recomendame una peli", "mode": "auto", "session_id": crisis_id},
        )

        assert status == 200
        assert body["mode"] == "vida"
        assert len(_model_calls(llm)) == 2
    finally:
        await _delete_user(db_session, user.id)


async def test_a_crisis_reply_written_by_the_model_also_holds(db_session: AsyncSession) -> None:
    """La marca es cualquier respuesta con una línea de ayuda, no solo la fija."""
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("bienestar"), _completion("Podés llamar al 0800-999-0091.")),
            "/v1/chat",
            user.id,
            {"text": "estoy re mal", "mode": "auto"},
        )
        llm = _fake(_completion("Acá estoy."))
        status, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "recomendame una peli", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 200
        assert body["mode"] == "bienestar"
        assert body["session_id"] == first["session_id"]
        assert len(_model_calls(llm)) == 1
    finally:
        await _delete_user(db_session, user.id)


async def _pinned_crisis_session(db_session: AsyncSession, user_id: uuid.UUID) -> str:
    """Una conversación en Vida elegida a mano, con una crisis y un intercambio después."""
    _, first = await _post(
        db_session,
        _fake(_completion("Hola.")),
        "/v1/chat",
        user_id,
        {"text": "hola", "mode": "vida"},
    )
    session_id = str(first["session_id"])
    for payload, llm in (
        ({"text": "no doy más, quiero matarme"}, _fake()),
        ({"text": "gracias"}, _fake(_completion("Acá estoy."))),
    ):
        _, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user_id,
            {**payload, "mode": "vida", "session_id": session_id},
        )
        assert body["session_id"] == session_id
    return session_id


async def test_after_a_crisis_in_another_mode_auto_stays_in_that_mode(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        session_id = await _pinned_crisis_session(db_session, user.id)
        llm = _fake(_completion("Te leo."))
        status, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "agendame el dentista", "mode": "auto", "session_id": session_id},
        )

        assert status == 200
        assert body["mode"] == "vida"
        assert body["session_id"] == session_id
        assert len(_model_calls(llm)) == 1
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# Un cambio de modo lleva los últimos intercambios (ADR-038 D2)
# ---------------------------------------------------------------------------


def _turn_texts(llm: FakeLlmClient) -> list[str]:
    """Los contenidos de los mensajes no-system de la llamada del turno (la última); del
    actual, solo el texto de la persona, sin el `<turn_context>` que lo abre (ADR-039 D1)."""
    messages = _model_calls(llm)[-1]["messages"]
    *history, current = [m.content or "" for m in messages if m.role != "system"]  # type: ignore[attr-defined, union-attr]
    return [*history, current.split("</turn_context>\n\n", 1)[-1]]


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_mode_switch_carries_the_last_exchanges(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        session_id: str | None = None
        for index in range(4):
            payload: dict[str, object] = {"text": f"charla {index}", "mode": "vida"}
            if session_id is not None:
                payload["session_id"] = session_id
            _, body = await _post(
                db_session, _fake(_completion(f"respuesta {index}")), "/v1/chat", user.id, payload
            )
            session_id = str(body["session_id"])

        llm = _fake(_completion("productividad"), _completion("Listo.", model_name="org/a"))
        status, switched = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "dale, agendalo", "mode": "auto", "session_id": session_id},
        )

        assert status == 200
        assert switched["mode"] == "productividad"
        assert switched["session_id"] != session_id
        assert _turn_texts(llm) == [
            "charla 1",
            "respuesta 1",
            "charla 2",
            "respuesta 2",
            "charla 3",
            "respuesta 3",
            "dale, agendalo",
        ]
        # Lo traído es solo contexto: no se guarda en la sesión nueva.
        llm_next = _fake(_completion("productividad"), _completion("Ok.", model_name="org/a"))
        await _post(
            db_session,
            llm_next,
            "/v1/chat",
            user.id,
            {"text": "a las 20", "mode": "auto", "session_id": switched["session_id"]},
        )
        assert _turn_texts(llm_next) == ["dale, agendalo", "Listo.", "a las 20"]
    finally:
        await _delete_user(db_session, user.id)


async def test_nothing_is_carried_out_of_bienestar(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("bienestar"), _completion("Te escucho.")),
            "/v1/chat",
            user.id,
            {"text": "estoy medio bajón", "mode": "auto"},
        )
        llm = _fake(_completion("vida"), _completion("Mirá esta."))
        await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "recomendame una peli", "mode": "auto", "session_id": first["session_id"]},
        )

        assert _turn_texts(llm) == ["recomendame una peli"]
    finally:
        await _delete_user(db_session, user.id)


async def test_nothing_is_carried_into_bienestar(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("vida"), _completion("Qué lindo.")),
            "/v1/chat",
            user.id,
            {"text": "fui al cine con Fede", "mode": "auto"},
        )
        llm = _fake(_completion("bienestar"), _completion("Te escucho."))
        status, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "igual estoy triste", "mode": "auto", "session_id": first["session_id"]},
        )

        assert status == 200
        assert body["mode"] == "bienestar"
        assert _turn_texts(llm) == ["igual estoy triste"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("how", ["closed", "idle"])
async def test_nothing_is_carried_from_an_ended_conversation(
    db_session: AsyncSession, how: str
) -> None:
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("Qué lindo.")),
            "/v1/chat",
            user.id,
            {"text": "fui al cine con Fede", "mode": "vida"},
        )
        await _end_session(db_session, str(first["session_id"]), how)

        llm = _fake(_completion("productividad"), _completion("Listo.", model_name="org/a"))
        await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "agendame el dentista", "mode": "auto", "session_id": first["session_id"]},
        )

        assert _turn_texts(llm) == ["agendame el dentista"]
    finally:
        await _delete_user(db_session, user.id)


async def test_a_crisis_reply_blocks_the_carry_over(db_session: AsyncSession) -> None:
    """Defensa en profundidad: aunque la sesión no retuviera el modo, lo de una
    conversación con una crisis no pasa a otra. Se apaga la retención para llegar al
    cambio de modo, que con ella no ocurre."""
    user = await _seed_user(db_session)
    try:
        session_id = await _pinned_crisis_session(db_session, user.id)
        llm = _fake(_completion("productividad"), _completion("Listo.", model_name="org/a"))
        with patch.object(ChatService, "crisis_holds", AsyncMock(return_value=False)):
            status, body = await _post(
                db_session,
                llm,
                "/v1/chat",
                user.id,
                {"text": "agendame el dentista", "mode": "auto", "session_id": session_id},
            )

        assert status == 200
        assert body["mode"] == "productividad"
        assert body["session_id"] != session_id
        assert _turn_texts(llm) == ["agendame el dentista"]
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# Qué dice un modo sin agenda ante un pedido de agendar (ADR-038 D3)
# ---------------------------------------------------------------------------

_ASK_AGAIN = "Pedímelo de nuevo y lo hago."
_MODE_BUTTON = "Elegí Productividad en el botón de modo"


def _fixed_system(llm: FakeLlmClient) -> str:
    """El system fijo (prompt del modo) de la llamada del turno (la última)."""
    return str(_model_calls(llm)[-1]["messages"][0].content)  # type: ignore[index]


async def test_auto_with_the_classifier_asks_to_repeat(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    llm = _fake(_completion("vida"), _completion("Eso no lo hice."))
    try:
        await _post(
            db_session, llm, "/v1/chat", user.id, {"text": "agendame el cine", "mode": "auto"}
        )

        assert _ASK_AGAIN in _fixed_system(llm)
        assert _MODE_BUTTON not in _fixed_system(llm)
    finally:
        await _delete_user(db_session, user.id)


async def test_an_explicit_mode_points_to_the_mode_button(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    llm = _fake(_completion("Eso no lo hice."))
    try:
        await _post(
            db_session, llm, "/v1/chat", user.id, {"text": "agendame el cine", "mode": "vida"}
        )

        assert _MODE_BUTTON in _fixed_system(llm)
        assert _ASK_AGAIN not in _fixed_system(llm)
    finally:
        await _delete_user(db_session, user.id)


async def test_auto_without_the_classifier_points_to_the_mode_button(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_classifier(monkeypatch, enabled=False)
    user = await _seed_user(db_session)
    llm = _fake(_completion("Eso no lo hice."))
    try:
        await _post(
            db_session, llm, "/v1/chat", user.id, {"text": "agendame el cine", "mode": "auto"}
        )

        assert _MODE_BUTTON in _fixed_system(llm)
        assert _ASK_AGAIN not in _fixed_system(llm)
    finally:
        await _delete_user(db_session, user.id)


async def test_a_conversation_held_after_a_crisis_points_to_the_mode_button(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        session_id = await _pinned_crisis_session(db_session, user.id)
        llm = _fake(_completion("Eso no lo hice."))
        _, body = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "agendame el cine", "mode": "auto", "session_id": session_id},
        )

        assert body["mode"] == "vida"
        assert _MODE_BUTTON in _fixed_system(llm)
        assert _ASK_AGAIN not in _fixed_system(llm)
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# Clasificador apagado (ADR-035 D7)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_off_without_session_answers_vida_without_classifying(
    db_session: AsyncSession, endpoint: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_classifier(monkeypatch, enabled=False)
    user = await _seed_user(db_session)
    llm = _fake(_completion("Te lo explico."))
    try:
        status, body = await _post(
            db_session, llm, endpoint, user.id, {"text": "explicame derivadas", "mode": "auto"}
        )

        assert status == 200
        assert body["mode"] == "vida"
        assert body["text"] == "Te lo explico."
        # Una sola llamada: el turno. El clasificador no corrió.
        assert len(_model_calls(llm)) == 1
        cs = await db_session.get(ChatSession, uuid.UUID(body["session_id"]))
        assert cs is not None
        assert cs.mode is Mode.VIDA
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_off_follows_the_session_mode(
    db_session: AsyncSession, endpoint: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_classifier(monkeypatch, enabled=False)
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("Te explico.")),
            endpoint,
            user.id,
            {"text": "explicame derivadas", "mode": "estudio"},
        )
        llm = _fake(_completion("Listo."))
        status, second = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {
                "text": "agendame el parcial el viernes",
                "mode": "auto",
                "session_id": first["session_id"],
            },
        )

        assert status == 200
        assert second["mode"] == "estudio"
        assert second["session_id"] == first["session_id"]
        assert len(_model_calls(llm)) == 1
    finally:
        await _delete_user(db_session, user.id)


async def test_off_classifier_spends_no_tokens(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _set_classifier(monkeypatch, enabled=False)
    user = await _seed_user(db_session)
    try:
        await _post(
            db_session,
            _fake(_completion("Hola.")),
            "/v1/chat",
            user.id,
            {"text": "hola", "mode": "auto"},
        )

        rows = list(
            await db_session.scalars(select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id))
        )
        assert [(r.calls, r.prompt_tokens, r.completion_tokens) for r in rows] == [(1, 10, 5)]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_off_crisis_still_goes_to_bienestar(
    db_session: AsyncSession, endpoint: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La detección de crisis es por patrones, no es el clasificador: corre igual."""
    _set_classifier(monkeypatch, enabled=False)
    user = await _seed_user(db_session)
    try:
        _, first = await _post(
            db_session,
            _fake(_completion("Listo.", model_name="org/a")),
            endpoint,
            user.id,
            {"text": "agendame el dentista", "mode": "productividad"},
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
        assert _model_calls(llm) == []
        assert body["session_id"] != first["session_id"]
        # El turno siguiente sigue en Bienestar: el modo de su sesión.
        follow = _fake(_completion("Acá estoy."))
        status, after = await _post(
            db_session,
            follow,
            endpoint,
            user.id,
            {"text": "gracias", "mode": "auto", "session_id": body["session_id"]},
        )
        assert status == 200
        assert after["mode"] == "bienestar"
        assert after["session_id"] == body["session_id"]
        assert len(_model_calls(follow)) == 1
    finally:
        await _delete_user(db_session, user.id)
