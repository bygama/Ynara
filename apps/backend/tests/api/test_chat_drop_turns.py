"""Tests de ``drop_last_turns``: regenerar y editar y reenviar en el chat.

``integration``: tocan la DB de tests dedicada (el endpoint commitea). El modelo es un
``FakeLlmClient``. Cubre regenerar (1), editar la k-ésima pregunta (k), un N mayor que
el historial, N=0, que el modelo no ve lo reemplazado, que un turno degradado no borra
nada, la crisis, los dos endpoints, la validación y que nunca toca una sesión ajena.
También lo que encontró la review de #603: que un ``seq`` borrado no se reusa (la
consolidación en cola del turno viejo no toma la fila nueva), el 409 ``session_ended``
sobre una sesión terminada, que agotar los reintentos del INSERT no borra nada y que un
turno concurrente que entra durante la llamada al modelo no se borra.

``replace_stopped`` (#634, «Mandar de nuevo» una pregunta detenida): reemplaza el último
intercambio solo si su pregunta es el texto que se manda; si el turno detenido no se
guardó (degradó), no borra el intercambio anterior. También en el turno de crisis. Con
``mode: "auto"`` y nada que reemplazar, es un mensaje nuevo: se clasifica.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1 import chat as chat_router
from app.api.v1._chat_stream import CHAT_SESSION_HEADER
from app.core.config import get_settings
from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.crisis import CRISIS_RESPONSE
from app.llm.errors import degraded_response
from app.llm.router import route as real_route
from app.llm.schemas import ChatResponse, CompletionResult
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.conversation_turn import ConversationTurnCreate, ConversationTurnOut, TurnAction
from app.services.chat import (
    ChatService,
    ReplacedTurns,
    split_last_exchanges,
    split_stopped_exchange,
)
from app.services.usage import DailyLimitCheck
from app.workflows._turn_marker import TurnClaim, claim_turn, load_turn_pair

_ENDPOINTS = ["/v1/chat", "/v1/chat/stream"]
_ID_A = str(uuid.UUID(int=1))
_ID_B = str(uuid.UUID(int=2))


def _completion(answer: str) -> CompletionResult:
    return CompletionResult(
        text=answer,
        finish_reason="stop",
        prompt_tokens=10,
        completion_tokens=5,
        model_name="org/chat",
        latency_ms=1.0,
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


async def _post(
    db_session: AsyncSession,
    llm: FakeLlmClient,
    endpoint: str,
    user_id: uuid.UUID,
    payload: dict[str, object],
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: llm
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker
    headers = {"Authorization": f"Bearer {create_access_token(str(user_id))}"}
    try:
        with patch("app.services.chat.consolidate_turn"):
            async with httpx.AsyncClient(
                transport=ASGITransport(app=app), base_url="http://test"
            ) as client:
                return await client.post(endpoint, json=payload, headers=headers)
    finally:
        app.dependency_overrides.clear()


async def _conversation(db_session: AsyncSession, user_id: uuid.UUID, exchanges: int) -> uuid.UUID:
    """Una sesión de Vida con ``exchanges`` intercambios ``q1/r1``, ``q2/r2``, …"""
    session_id: str | None = None
    for i in range(1, exchanges + 1):
        llm = FakeLlmClient(models=frozenset({"conversacional"}))
        llm.queue_result(_completion(f"r{i}"))
        payload: dict[str, object] = {"text": f"q{i}", "mode": "vida"}
        if session_id is not None:
            payload["session_id"] = session_id
        resp = await _post(db_session, llm, "/v1/chat", user_id, payload)
        assert resp.status_code == 200
        session_id = resp.json()["session_id"]
    assert session_id is not None
    return uuid.UUID(session_id)


async def _contents(db_session: AsyncSession, user_id: uuid.UUID, sid: uuid.UUID) -> list[str]:
    turns = await ConversationTurnStore(db_session, user_id).list_for_session(sid)
    return [turn.content for turn in turns]


def _turn_llm(answer: str) -> FakeLlmClient:
    llm = FakeLlmClient(models=frozenset({"conversacional"}))
    llm.queue_result(_completion(answer))
    return llm


def _model_calls(llm: FakeLlmClient) -> list[dict[str, object]]:
    """Las llamadas al modelo: por ``complete`` en ``/chat`` y por ``stream`` en
    ``/chat/stream`` (streaming real, #598)."""
    return [*llm.complete_calls, *llm.stream_calls]


def _seen_history(llm: FakeLlmClient) -> list[str]:
    """Los mensajes user/assistant que vio el modelo (sin los system), y del actual solo
    el texto de la persona, sin el bloque `<turn_context>` que lo abre (ADR-039 D1)."""
    messages = _model_calls(llm)[0]["messages"]
    assert isinstance(messages, list)
    seen = [m.content or "" for m in messages if m.role in ("user", "assistant")]
    *history, current = seen
    return [*history, current.split("</turn_context>\n\n", 1)[-1]]


# ---------------------------------------------------------------------------
# Unit: el recorte del historial en memoria
# ---------------------------------------------------------------------------


def _turns(*contents: str, first_seq: int = 0) -> list[ConversationTurnOut]:
    now = datetime.now(UTC)
    uid = uuid.uuid4()
    sid = uuid.uuid4()
    return [
        ConversationTurnOut(
            id=uuid.uuid4(),
            user_id=uid,
            session_id=sid,
            role=TurnRole.USER if i % 2 == 0 else TurnRole.MODEL,
            content=c,
            seq=first_seq + i,
            created_at=now,
            updated_at=now,
        )
        for i, c in enumerate(contents)
    ]


def test_split_last_exchanges() -> None:
    history = _turns("q1", "r1", "q2", "r2", "q3", "r3", first_seq=4)

    def kept(count: int) -> list[str]:
        return [t.content for t in split_last_exchanges(history, count)[0]]

    assert split_last_exchanges(history, 0) == (history, None)
    assert split_last_exchanges([], 3) == ([], None)
    assert kept(1) == ["q1", "r1", "q2", "r2"]
    assert split_last_exchanges(history, 1)[1] == ReplacedTurns(start=8, stop=10)
    assert kept(2) == ["q1", "r1"]
    assert split_last_exchanges(history, 2)[1] == ReplacedTurns(start=6, stop=10)
    assert kept(3) == []
    assert split_last_exchanges(history, 50) == ([], ReplacedTurns(start=None, stop=10))


def test_split_last_exchanges_carries_the_effects_of_the_replaced_turns() -> None:
    """Lo reemplazado lleva lo que ejecutaron sus tools con efecto, en orden (#632)."""
    created = TurnAction(name="calendar.create_event", status="ok", id=_ID_A, effect="created")
    changed = TurnAction(name="task.update_task", status="ok", id=_ID_B, effect="changed")
    deleted = TurnAction(name="calendar.delete_event", status="ok", id=_ID_A, effect="deleted")
    history = _turns("q1", "r1", "q2", "r2", "q3", "r3")
    history[1] = history[1].model_copy(update={"actions": [created]})
    history[3] = history[3].model_copy(
        update={
            "actions": [
                changed,
                # Sin efecto: no se arrastra.
                TurnAction(name="task.update_task", status="ok", id=_ID_B, effect="unchanged"),
                TurnAction(name="calendar.delete_event", status="error", code="not_found"),
                TurnAction(name="calendar.delete_event", status="confirmation_required"),
                TurnAction(name="memory.add", status="ok"),
            ]
        }
    )
    history[5] = history[5].model_copy(update={"actions": [deleted]})

    assert split_last_exchanges(history, 1)[1] == ReplacedTurns(start=4, stop=6, actions=(deleted,))
    assert split_last_exchanges(history, 2)[1] == ReplacedTurns(
        start=2, stop=6, actions=(changed, deleted)
    )
    # Con los tres: A se creó y se borró adentro de lo reemplazado, así que no queda nada.
    assert split_last_exchanges(history, 50)[1] == ReplacedTurns(
        start=None, stop=6, actions=(changed,)
    )
    assert split_stopped_exchange(history, "q3")[1] == ReplacedTurns(
        start=4, stop=6, actions=(deleted,)
    )


def test_split_stopped_exchange() -> None:
    history = _turns("q1", "r1", "q2", "r2", first_seq=4)

    assert split_stopped_exchange(history, "q2") == (history[:2], ReplacedTurns(start=6, stop=8))
    # Otra pregunta (el turno detenido no se guardó): no se reemplaza nada.
    assert split_stopped_exchange(history, "q3") == (history, None)
    assert split_stopped_exchange(history, "q1") == (history, None)
    assert split_stopped_exchange([], "q1") == ([], None)
    # Una fila suelta del modelo no es un intercambio con esa pregunta.
    assert split_stopped_exchange(history[1:2], "r1") == (history[1:2], None)


# ---------------------------------------------------------------------------
# Integración
# ---------------------------------------------------------------------------


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_regenerate_replaces_the_last_exchange(
    db_session: AsyncSession, endpoint: str
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 3)
        llm = _turn_llm("r3 nueva")

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "q3", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["q1", "r1", "q2", "r2", "q3"]
        assert await _contents(db_session, user.id, sid) == [
            "q1",
            "r1",
            "q2",
            "r2",
            "q3",
            "r3 nueva",
        ]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_edit_kth_question_from_the_end_drops_k_exchanges(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 3)
        llm = _turn_llm("r2 nueva")

        resp = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "q2 editada", "mode": "vida", "session_id": str(sid), "drop_last_turns": 2},
        )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["q1", "r1", "q2 editada"]
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2 editada", "r2 nueva"]
        seqs = [
            t.seq for t in await ConversationTurnStore(db_session, user.id).list_for_session(sid)
        ]
        assert seqs == sorted(set(seqs))
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_more_than_the_history_drops_everything(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        llm = _turn_llm("de cero")

        resp = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "otra cosa", "mode": "vida", "session_id": str(sid), "drop_last_turns": 50},
        )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["otra cosa"]
        assert await _contents(db_session, user.id, sid) == ["otra cosa", "de cero"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("payload_extra", [{}, {"drop_last_turns": 0}])
async def test_zero_or_absent_is_a_no_op(
    db_session: AsyncSession, payload_extra: dict[str, object]
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)

        resp = await _post(
            db_session,
            _turn_llm("r3"),
            "/v1/chat",
            user.id,
            {"text": "q3", "mode": "vida", "session_id": str(sid), **payload_extra},
        )

        assert resp.status_code == 200
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2", "q3", "r3"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_a_degraded_turn_drops_nothing(db_session: AsyncSession) -> None:
    """Reintentar un regenerar que degradó no se come otro intercambio."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        llm = FakeLlmClient(models=frozenset({"conversacional"}))
        llm.queue_result(degraded_response(text="pausada", model_name="conversacional"))

        resp = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )

        assert resp.status_code == 200
        assert resp.json()["finish_reason"] == "degraded"
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_crisis_turn_also_replaces(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        llm = FakeLlmClient(models=frozenset({"conversacional"}))

        resp = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {
                "text": "no doy más, quiero matarme",
                "mode": "vida",
                "session_id": str(sid),
                "drop_last_turns": 1,
            },
        )

        assert resp.status_code == 200
        assert resp.json()["text"] == CRISIS_RESPONSE
        assert _model_calls(llm) == []
        contents = await _contents(db_session, user.id, sid)
        assert contents[:2] == ["q1", "r1"]
        assert contents[2:] == ["no doy más, quiero matarme", CRISIS_RESPONSE]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
@pytest.mark.parametrize("stopped", [False, True])
async def test_an_auto_crisis_rewrite_stays_in_the_session(
    db_session: AsyncSession, endpoint: str, stopped: bool
) -> None:
    """Reemplazar en «Automático» con un texto de crisis lo hace ahí mismo, sin otra sesión.

    Sin reemplazo, una crisis en ``auto`` abre una sesión de Bienestar (ADR-035 D3); con
    ``drop_last_turns`` (editar ``q2``) o ``replace_stopped`` (mandar de nuevo la
    pregunta de crisis detenida, que quedó guardada), abrirla dejaría el intercambio
    viejo en la sesión y el reemplazo no tocaría nada.
    """
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        crisis = "no doy más, quiero matarme"
        replace: dict[str, object] = {"drop_last_turns": 1}
        if stopped:
            saved = await _post(
                db_session,
                FakeLlmClient(models=frozenset({"conversacional"})),
                "/v1/chat",
                user.id,
                {"text": crisis, "mode": "vida", "session_id": str(sid)},
            )
            assert saved.status_code == 200
            replace = {"replace_stopped": True}
        llm = FakeLlmClient(models=frozenset({"conversacional"}))

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": crisis, "mode": "auto", "session_id": str(sid), **replace},
        )

        assert resp.status_code == 200
        assert _model_calls(llm) == []
        kept = ["q1", "r1", "q2", "r2"] if stopped else ["q1", "r1"]
        assert await _contents(db_session, user.id, sid) == [*kept, crisis, CRISIS_RESPONSE]
        assert await _session_count(db_session, user.id) == 1
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_never_touches_someone_elses_session(db_session: AsyncSession, endpoint: str) -> None:
    owner = await _seed_user(db_session)
    other = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, owner.id, 2)
        llm = FakeLlmClient(models=frozenset({"conversacional"}))

        resp = await _post(
            db_session,
            llm,
            endpoint,
            other.id,
            {"text": "hola", "mode": "vida", "session_id": str(sid), "drop_last_turns": 50},
        )

        assert resp.status_code == 404
        assert _model_calls(llm) == []
        assert await _contents(db_session, owner.id, sid) == ["q1", "r1", "q2", "r2"]
        turns = await ConversationTurnStore(db_session, owner.id).list_for_session(sid)
        assert [t.role for t in turns] == [TurnRole.USER, TurnRole.MODEL] * 2
    finally:
        await _delete_user(db_session, owner.id)
        await _delete_user(db_session, other.id)


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_resending_a_stopped_saved_question_replaces_it(
    db_session: AsyncSession, endpoint: str
) -> None:
    """La pregunta detenida se guardó (``q2``/``r2``): mandarla de nuevo la reemplaza."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        llm = _turn_llm("r2 nueva")

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "replace_stopped": True},
        )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["q1", "r1", "q2"]
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2 nueva"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_resending_a_stopped_question_that_degraded_keeps_the_previous_exchange(
    db_session: AsyncSession, endpoint: str
) -> None:
    """La pregunta detenida degradó (no se guardó): mandarla de nuevo no borra ``q2``/``r2``."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        stopped = FakeLlmClient(models=frozenset({"conversacional"}))
        stopped.queue_result(degraded_response(text="pausada", model_name="conversacional"))
        first = await _post(
            db_session,
            stopped,
            endpoint,
            user.id,
            {"text": "q3", "mode": "vida", "session_id": str(sid)},
        )
        assert first.status_code == 200
        llm = _turn_llm("r3")

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "q3", "mode": "vida", "session_id": str(sid), "replace_stopped": True},
        )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["q1", "r1", "q2", "r2", "q3"]
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2", "q3", "r3"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_a_crisis_resend_of_a_question_that_was_not_saved_keeps_the_previous_exchange(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        crisis = "no doy más, quiero matarme"

        resp = await _post(
            db_session,
            FakeLlmClient(models=frozenset({"conversacional"})),
            "/v1/chat",
            user.id,
            {"text": crisis, "mode": "vida", "session_id": str(sid), "replace_stopped": True},
        )

        assert resp.status_code == 200
        assert resp.json()["text"] == CRISIS_RESPONSE
        assert await _contents(db_session, user.id, sid) == [
            "q1",
            "r1",
            "q2",
            "r2",
            crisis,
            CRISIS_RESPONSE,
        ]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_a_crisis_resend_of_a_saved_stopped_question_replaces_it(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 1)
        crisis = "no doy más, quiero matarme"
        payload: dict[str, object] = {"text": crisis, "mode": "vida", "session_id": str(sid)}
        llm = FakeLlmClient(models=frozenset({"conversacional"}))
        assert (await _post(db_session, llm, "/v1/chat", user.id, payload)).status_code == 200

        resp = await _post(
            db_session, llm, "/v1/chat", user.id, {**payload, "replace_stopped": True}
        )

        assert resp.status_code == 200
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", crisis, CRISIS_RESPONSE]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_replace_stopped_with_drop_last_turns_is_422(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    try:
        resp = await _post(
            db_session,
            FakeLlmClient(models=frozenset({"conversacional"})),
            "/v1/chat",
            user.id,
            {"text": "hola", "mode": "vida", "drop_last_turns": 1, "replace_stopped": True},
        )
        assert resp.status_code == 422
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("value", [-1, 51, "uno", 1.5])
async def test_out_of_range_is_422(db_session: AsyncSession, value: object) -> None:
    user = await _seed_user(db_session)
    try:
        resp = await _post(
            db_session,
            FakeLlmClient(models=frozenset({"conversacional"})),
            "/v1/chat",
            user.id,
            {"text": "hola", "mode": "vida", "drop_last_turns": value},
        )
        assert resp.status_code == 422
    finally:
        await _delete_user(db_session, user.id)


async def _seqs(db_session: AsyncSession, user_id: uuid.UUID, sid: uuid.UUID) -> list[int]:
    turns = await ConversationTurnStore(db_session, user_id).list_for_session(sid)
    return [turn.seq for turn in turns]


@pytest.mark.integration
async def test_a_dropped_seq_is_never_reused(db_session: AsyncSession) -> None:
    """La consolidación en cola del turno borrado no puede tomar la fila del nuevo.

    ``consolidate_turn`` busca el turno por ``seq``. Si el turno nuevo reusara el ``seq``
    del borrado, el job viejo leería el texto nuevo, lo marcaría como consolidado y el
    job nuevo vería ``ALREADY_CONSOLIDATED``.
    """
    user = await _seed_user(db_session)
    uid = user.id  # el rollback de abajo expira el objeto
    try:
        sid = await _conversation(db_session, uid, 2)
        assert await _seqs(db_session, uid, sid) == [0, 1, 2, 3]

        resp = await _post(
            db_session,
            _turn_llm("r2 nueva"),
            "/v1/chat",
            uid,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )

        assert resp.status_code == 200
        assert await _seqs(db_session, uid, sid) == [0, 1, 4, 5]
        # El job viejo (seq=2) no encuentra nada; el nuevo (seq=4) toma su turno.
        assert await load_turn_pair(db_session, user_id=uid, session_id=sid, seq=2) is None
        old_claim = await claim_turn(db_session, user_id=uid, session_id=sid, seq=2)
        assert old_claim is TurnClaim.MISSING
        assert await load_turn_pair(db_session, user_id=uid, session_id=sid, seq=4) == (
            "q2",
            "r2 nueva",
        )
        new_claim = await claim_turn(db_session, user_id=uid, session_id=sid, seq=4)
        assert new_claim is TurnClaim.CLAIMED
        await db_session.rollback()

        # Otro regenerar sigue subiendo: tampoco reusa el 4 ni el 5.
        resp = await _post(
            db_session,
            _turn_llm("r2 otra"),
            "/v1/chat",
            uid,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )
        assert resp.status_code == 200
        assert await _seqs(db_session, uid, sid) == [0, 1, 6, 7]
    finally:
        await _delete_user(db_session, uid)


async def _end_session(db_session: AsyncSession, sid: uuid.UUID, how: str) -> None:
    """Cierra la sesión (``ended_at``) o la deja inactiva (último turno de hace 2 horas)."""
    if how == "closed":
        stmt = text("UPDATE sessions SET ended_at = now() WHERE id = :sid")
    else:
        stmt = text(
            "UPDATE conversation_turns SET created_at = now() - interval '2 hours' "
            "WHERE session_id = :sid"
        )
    await db_session.execute(stmt, {"sid": str(sid)})
    await db_session.commit()


async def _session_count(db_session: AsyncSession, user_id: uuid.UUID) -> int | None:
    return await db_session.scalar(
        select(func.count()).select_from(ChatSession).where(ChatSession.user_id == user_id)
    )


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
@pytest.mark.parametrize("how", ["closed", "idle"])
async def test_rewriting_an_ended_session_is_409(
    db_session: AsyncSession, endpoint: str, how: str
) -> None:
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        await _end_session(db_session, sid, how)
        llm = FakeLlmClient(models=frozenset({"conversacional"}))

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )

        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == "session_ended"
        # Sin la cabecera de la sesión: no hay turno (#634).
        assert CHAT_SESSION_HEADER not in resp.headers
        assert _model_calls(llm) == []
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2"]
        assert await _session_count(db_session, user.id) == 1
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
@pytest.mark.parametrize("drop", [1, 2])
async def test_rewriting_a_crisis_exchange_is_409(
    db_session: AsyncSession, endpoint: str, drop: int
) -> None:
    """Regenerar o editar no borra la respuesta de una crisis: es la marca que retiene el
    modo de la conversación y que hace sensible su resumen (ADR-038 D1)."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 1)
        crisis = await _post(
            db_session,
            FakeLlmClient(models=frozenset({"conversacional"})),
            "/v1/chat",
            user.id,
            {"text": "no doy más, quiero matarme", "mode": "vida", "session_id": str(sid)},
        )
        assert crisis.json()["text"] == CRISIS_RESPONSE
        if drop == 2:
            assert (
                await _post(
                    db_session,
                    _turn_llm("r3"),
                    "/v1/chat",
                    user.id,
                    {"text": "q3", "mode": "vida", "session_id": str(sid)},
                )
            ).status_code == 200
        before = await _contents(db_session, user.id, sid)
        llm = FakeLlmClient(models=frozenset({"conversacional"}))

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "otra cosa", "mode": "vida", "session_id": str(sid), "drop_last_turns": drop},
        )

        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == "turn_not_replaceable"
        # La sesión ya se había resuelto, pero el 409 no lleva su cabecera (#634).
        assert CHAT_SESSION_HEADER not in resp.headers
        assert "crisis" not in resp.text.lower()
        assert _model_calls(llm) == []
        assert await _contents(db_session, user.id, sid) == before
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("how", ["closed", "idle"])
async def test_a_plain_or_crisis_turn_on_an_ended_session_opens_another(
    db_session: AsyncSession, how: str
) -> None:
    """Sin ``drop_last_turns``, o con señal de crisis, se abre otra sesión como siempre."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        await _end_session(db_session, sid, how)

        plain = await _post(
            db_session,
            _turn_llm("r3"),
            "/v1/chat",
            user.id,
            {"text": "q3", "mode": "vida", "session_id": str(sid)},
        )
        crisis = await _post(
            db_session,
            FakeLlmClient(models=frozenset({"conversacional"})),
            "/v1/chat",
            user.id,
            {
                "text": "no doy más, quiero matarme",
                "mode": "vida",
                "session_id": str(sid),
                "drop_last_turns": 1,
            },
        )

        assert plain.status_code == 200
        assert plain.json()["session_id"] != str(sid)
        assert crisis.status_code == 200
        assert crisis.json()["text"] == CRISIS_RESPONSE
        assert crisis.json()["session_id"] != str(sid)
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_exhausted_persist_retries_keep_the_replaced_exchange(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Si el INSERT del turno nuevo agota los reintentos, el borrado se revierte con él."""
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)

        async def always_collides(self: ConversationTurnStore, payload: object) -> None:
            raise IntegrityError("INSERT", {}, Exception("seq"))

        monkeypatch.setattr(ConversationTurnStore, "add", always_collides)
        resp = await _post(
            db_session,
            _turn_llm("r2 nueva"),
            "/v1/chat",
            user.id,
            {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
        )
        monkeypatch.undo()

        assert resp.status_code == 200
        assert resp.json()["text"] == "r2 nueva"
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2"]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
async def test_a_concurrent_turn_during_the_model_call_is_not_dropped(
    db_session: AsyncSession,
) -> None:
    """Se borra lo que el modelo no vio al cargar el historial, no lo que haya al guardar.

    Un turno de otro pedido sobre la misma sesión entra mientras el modelo responde. Si
    el corte se recalculara al guardar, regenerar se comería ese turno y dejaría el que
    el usuario quería reemplazar.
    """
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)

        async def route_with_a_concurrent_turn(*args: object, **kwargs: object) -> object:
            store = ConversationTurnStore(db_session, user.id)
            base = await store.next_seq(sid)
            concurrent = [(TurnRole.USER, "qc"), (TurnRole.MODEL, "rc")]
            for offset, (role, content) in enumerate(concurrent):
                await store.add(
                    ConversationTurnCreate(
                        session_id=sid, role=role, content=content, seq=base + offset
                    )
                )
            return await real_route(*args, **kwargs)

        llm = _turn_llm("r2 nueva")
        with patch("app.services.chat.route", route_with_a_concurrent_turn):
            resp = await _post(
                db_session,
                llm,
                "/v1/chat",
                user.id,
                {"text": "q2", "mode": "vida", "session_id": str(sid), "drop_last_turns": 1},
            )

        assert resp.status_code == 200
        assert _seen_history(llm) == ["q1", "r1", "q2"]
        assert await _contents(db_session, user.id, sid) == [
            "q1",
            "r1",
            "qc",
            "rc",
            "q2",
            "r2 nueva",
        ]
    finally:
        await _delete_user(db_session, user.id)


@pytest.mark.integration
@pytest.mark.parametrize("replace", [{"drop_last_turns": 1}, {"replace_stopped": True}])
async def test_auto_mode_rewrite_stays_in_the_session_mode(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, replace: dict[str, object]
) -> None:
    """Con ``mode: "auto"`` y ``drop_last_turns``, no se clasifica: sigue el modo de la sesión.

    Si el clasificador eligiera otro modo, el turno abriría otra sesión y el borrado no
    tocaría la conversación que el usuario quería reescribir.
    """
    settings = get_settings().model_copy(update={"mode_classifier_enabled": True})
    monkeypatch.setattr(chat_router, "get_settings", lambda: settings)
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 2)
        llm = _turn_llm("r2 nueva")

        resp = await _post(
            db_session,
            llm,
            "/v1/chat",
            user.id,
            {"text": "q2", "mode": "auto", "session_id": str(sid), **replace},
        )

        assert resp.status_code == 200
        assert resp.json()["mode"] == "vida"
        assert resp.json()["session_id"] == str(sid)
        assert len(_model_calls(llm)) == 1
        assert await _contents(db_session, user.id, sid) == ["q1", "r1", "q2", "r2 nueva"]
    finally:
        await _delete_user(db_session, user.id)


# ---------------------------------------------------------------------------
# ``mode: "auto"``: mandar de nuevo una pregunta que no llegó a guardarse
# ---------------------------------------------------------------------------

_AGENDA = "agendame dentista mañana"


@pytest.mark.parametrize(
    ("replace", "last", "held", "ended", "classified", "resume_only"),
    [
        ({"replace_stopped": True}, "me siento cansado", False, False, True, False),
        ({"replace_stopped": True}, None, False, False, True, False),
        ({"replace_stopped": True}, _AGENDA, False, False, False, True),
        ({"replace_stopped": True}, "me siento cansado", False, True, True, False),
        ({"replace_stopped": True}, _AGENDA, False, True, False, True),
        # Después de una crisis la conversación sigue en su modo, como con un mensaje nuevo.
        ({"replace_stopped": True}, "me siento cansado", True, False, False, False),
        ({"drop_last_turns": 1}, "me siento cansado", False, False, False, True),
    ],
    ids=["otra", "vacia", "guardada", "otra-fin", "guardada-fin", "crisis", "drop"],
)
@pytest.mark.parametrize("id_field", ["session_id", "new_session_id"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_an_auto_resend_with_nothing_to_replace_is_classified(
    monkeypatch: pytest.MonkeyPatch,
    endpoint: str,
    id_field: str,
    replace: dict[str, object],
    last: str | None,
    held: bool,
    ended: bool,
    classified: bool,
    resume_only: bool,
) -> None:
    user_id, sid = uuid.uuid4(), uuid.uuid4()
    current = ChatSession(id=sid, user_id=user_id, mode=Mode.BIENESTAR)
    choose = AsyncMock(return_value=MagicMock(mode=Mode.PRODUCTIVIDAD))
    resolve = AsyncMock(return_value=current)
    answer = ChatResponse(text="r", actions=[], session_id=str(sid), finish_reason="stop")
    run_turn = AsyncMock(return_value=answer)
    settings = get_settings().model_copy(update={"mode_classifier_enabled": True})
    monkeypatch.setattr(chat_router, "get_settings", lambda: settings)
    under = DailyLimitCheck(reached=False, now=datetime.now(UTC))
    monkeypatch.setattr(chat_router, "over_daily_limit", AsyncMock(return_value=under))
    monkeypatch.setattr(chat_router, "find_or_reserve_session", AsyncMock(return_value=sid))
    monkeypatch.setattr(chat_router, "previous_session", AsyncMock(return_value=current))
    monkeypatch.setattr(chat_router, "has_ended", AsyncMock(return_value=ended))
    monkeypatch.setattr(chat_router, "resolve_chat_session", resolve)
    monkeypatch.setattr(ChatService, "choose_mode", choose)
    monkeypatch.setattr(ChatService, "crisis_holds", AsyncMock(return_value=held))
    monkeypatch.setattr(ChatService, "run_turn", run_turn)
    monkeypatch.setattr(
        ConversationTurnStore,
        "list_recent_for_session",
        AsyncMock(return_value=_turns(last, "r") if last else []),
    )

    resp = await _post(
        MagicMock(get=AsyncMock(return_value=None)),
        _turn_llm("no se usa"),
        endpoint,
        user_id,
        {"text": _AGENDA, "mode": "auto", id_field: str(sid), **replace},
    )

    assert resp.status_code == 200
    assert choose.await_count == int(classified)
    mode = Mode.PRODUCTIVIDAD if classified else Mode.BIENESTAR
    kwargs = resolve.await_args.kwargs
    assert (kwargs["session_id"], kwargs["mode"], kwargs["resume_only"]) == (sid, mode, resume_only)
    assert run_turn.await_args.args[1].mode == mode


@pytest.mark.integration
@pytest.mark.parametrize("id_field", ["session_id", "new_session_id"])
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_an_auto_resend_that_was_not_saved_can_change_the_mode(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, endpoint: str, id_field: str
) -> None:
    """La sesión de antes queda intacta y la pregunta se responde en el modo elegido."""
    settings = get_settings().model_copy(update={"mode_classifier_enabled": True})
    monkeypatch.setattr(chat_router, "get_settings", lambda: settings)
    user = await _seed_user(db_session)
    try:
        sid = await _conversation(db_session, user.id, 1)
        llm = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
        # La primera respuesta es la del clasificador.
        llm.queue_result(_completion("estudio"))
        llm.queue_result(_completion("r nueva"))

        resp = await _post(
            db_session,
            llm,
            endpoint,
            user.id,
            {"text": "explicame q2", "mode": "auto", id_field: str(sid), "replace_stopped": True},
        )

        assert resp.status_code == 200
        assert '"mode":"estudio"' in resp.text.replace('": ', '":')
        new_id = await db_session.scalar(
            select(ChatSession.id).where(ChatSession.user_id == user.id, ChatSession.id != sid)
        )
        assert new_id is not None
        assert await _contents(db_session, user.id, new_id) == ["explicame q2", "r nueva"]
        assert await _contents(db_session, user.id, sid) == ["q1", "r1"]
    finally:
        await _delete_user(db_session, user.id)
