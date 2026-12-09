"""Regenerar un turno con acciones le dice al modelo lo que ya hizo la versión anterior (#632).

«Agendame el dentista el viernes» → el modelo llama ``calendar.create_event``. La persona
toca «Repetir» (``drop_last_turns: 1``): el intercambio se borra de
``conversation_turns`` con su registro de acciones, pero el evento sigue en la agenda.
Sin el registro, el modelo vuelve a ver el pedido, lo agenda otra vez y queda duplicado.

El turno que reemplaza intercambios lleva en su contexto (``<turn_context>``, no en el
texto de la persona ni en el historial cacheado) lo que ya ejecutaron los reemplazados,
y lo guarda con sus propias acciones: regenerar dos veces no pierde el registro.

``integration``: corre contra la DB de tests y el endpoint commitea, así que cada test
borra su ``User`` al final.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.errors import degraded_response
from app.llm.schemas import CompletionResult, ToolCall
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.models.user import User

pytestmark = pytest.mark.integration

_ENDPOINTS = ["/v1/chat", "/v1/chat/stream"]
_ASK = "agendame el dentista el viernes"
# Lo que identifica la línea del registro arrastrado en el contexto del turno.
_PREVIOUS = "[Registro interno de las tools de la versión anterior"


def _completion(answer: str, *, tool_calls: list[ToolCall] | None = None) -> CompletionResult:
    return CompletionResult(
        text=answer,
        finish_reason="tool_calls" if tool_calls else "stop",
        tool_calls=tool_calls or [],
        prompt_tokens=10,
        completion_tokens=5,
        model_name="org/agent",
        latency_ms=1.0,
    )


def _create_llm() -> FakeLlmClient:
    """Un turno que agenda el dentista y lo confirma."""
    llm = FakeLlmClient(models=frozenset({"agente"}))
    create = ToolCall(
        id="tc-1",
        name="calendar.create_event",
        arguments={"title": "Dentista", "start_at": "2026-12-11T09:00:00-03:00"},
    )
    llm.queue_result(_completion("", tool_calls=[create]))
    llm.queue_result(_completion("Listo, agendado."))
    return llm


def _answer_llm(answer: str) -> FakeLlmClient:
    llm = FakeLlmClient(models=frozenset({"agente"}))
    llm.queue_result(_completion(answer))
    return llm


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


def _current_message(llm: FakeLlmClient) -> tuple[str, str]:
    """El contexto del turno y el texto de la persona del mensaje actual del modelo."""
    messages = [*llm.complete_calls, *llm.stream_calls][0]["messages"]
    assert isinstance(messages, list)
    context, person = (messages[-1].content or "").split("</turn_context>\n\n", 1)
    return context, person


def _history(llm: FakeLlmClient) -> list[str]:
    """Los mensajes del historial que vio el modelo (sin el system ni el actual)."""
    messages = [*llm.complete_calls, *llm.stream_calls][0]["messages"]
    assert isinstance(messages, list)
    return [m.content or "" for m in messages[1:-1]]


@pytest.fixture
async def user(db_session: AsyncSession) -> AsyncIterator[User]:
    user = User()
    db_session.add(user)
    await db_session.flush()
    await db_session.refresh(user)
    yield user
    await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
    await db_session.commit()


async def _first_turn(db_session: AsyncSession, user: User) -> tuple[str, str]:
    """El turno que agenda: devuelve el id de la sesión y el del evento creado."""
    resp = await _post(
        db_session, _create_llm(), "/v1/chat", user.id, {"text": _ASK, "mode": "productividad"}
    )
    assert resp.status_code == 200
    body = resp.json()
    return body["session_id"], body["actions"][0]["result"]["id"]


async def _stored_actions(
    db_session: AsyncSession, user: User, sid: str
) -> list[list[tuple[str, str | None, str | None]] | None]:
    """Las acciones guardadas de cada turno de la sesión: (tool, id, efecto)."""
    turns = await ConversationTurnStore(db_session, user.id).list_for_session(uuid.UUID(sid))
    return [
        [(a.name, a.id, a.effect) for a in turn.actions] if turn.actions else None for turn in turns
    ]


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_a_regenerate_tells_the_model_what_the_previous_version_did(
    db_session: AsyncSession, user: User, endpoint: str
) -> None:
    sid, event_id = await _first_turn(db_session, user)
    llm = _answer_llm("Ya lo tenés agendado el viernes.")

    resp = await _post(
        db_session,
        llm,
        endpoint,
        user.id,
        {"text": _ASK, "mode": "productividad", "session_id": sid, "drop_last_turns": 1},
    )

    assert resp.status_code == 200
    context, person = _current_message(llm)
    assert _PREVIOUS in context
    assert f"calendar.create_event, ok, creado, id={event_id}" in context
    # No va en las palabras de la persona ni en el historial (el prefijo cacheado).
    assert person == _ASK
    assert _history(llm) == []
    # Lo que se guarda: la pregunta tal cual y la respuesta con el registro arrastrado.
    turns = await ConversationTurnStore(db_session, user.id).list_for_session(uuid.UUID(sid))
    assert [t.content for t in turns] == [_ASK, "Ya lo tenés agendado el viernes."]
    assert turns[1].actions is not None
    assert [(a.name, a.id, a.effect) for a in turns[1].actions] == [
        ("calendar.create_event", event_id, "created")
    ]


async def test_regenerating_twice_keeps_the_record(db_session: AsyncSession, user: User) -> None:
    sid, event_id = await _first_turn(db_session, user)
    payload = {"text": _ASK, "mode": "productividad", "session_id": sid, "drop_last_turns": 1}
    first = await _post(db_session, _answer_llm("Ya está agendado."), "/v1/chat", user.id, payload)
    assert first.status_code == 200
    llm = _answer_llm("Sigue agendado el viernes.")

    second = await _post(db_session, llm, "/v1/chat/stream", user.id, payload)

    assert second.status_code == 200
    context, _ = _current_message(llm)
    assert _PREVIOUS in context
    assert f"calendar.create_event, ok, creado, id={event_id}" in context
    # Sin duplicar: una sola entrada del evento creado, aunque pasó por dos reemplazos.
    assert context.count(f"id={event_id}") == 1


async def test_the_record_joins_what_the_new_version_did(
    db_session: AsyncSession, user: User
) -> None:
    """La versión nueva también ejecuta: se guardan las dos, en el orden en que corrieron."""
    sid, event_id = await _first_turn(db_session, user)
    llm = FakeLlmClient(models=frozenset({"agente"}))
    delete = ToolCall(
        id="tc-2",
        name="calendar.delete_event",
        arguments={"event_id": event_id, "confirmed": True},
    )
    llm.queue_result(_completion("", tool_calls=[delete]))
    llm.queue_result(_completion("Lo borré."))

    resp = await _post(
        db_session,
        llm,
        "/v1/chat",
        user.id,
        {"text": "mejor no", "mode": "productividad", "session_id": sid, "drop_last_turns": 1},
    )

    assert resp.status_code == 200
    turns = await ConversationTurnStore(db_session, user.id).list_for_session(uuid.UUID(sid))
    assert turns[1].actions is not None
    assert [(a.name, a.effect) for a in turns[1].actions] == [
        ("calendar.create_event", "created"),
        ("calendar.delete_event", "deleted"),
    ]

    # Otro «Repetir»: el evento se creó y se borró adentro de lo reemplazado, no queda nada.
    again = _answer_llm("¿Lo agendo de nuevo?")
    resp = await _post(
        db_session,
        again,
        "/v1/chat",
        user.id,
        {"text": "mejor no", "mode": "productividad", "session_id": sid, "drop_last_turns": 1},
    )
    assert resp.status_code == 200
    context, _ = _current_message(again)
    assert _PREVIOUS not in context
    assert await _stored_actions(db_session, user, sid) == [None, None]


async def test_an_edit_over_a_create_and_its_delete_carries_nothing(
    db_session: AsyncSession, user: User
) -> None:
    """Agendó en el primer intercambio y borró en el segundo; la persona edita el primero
    (``drop_last_turns: 2``). Lo neto es nada: el modelo no lee «creado» ni «no lo vuelvas
    a ejecutar» sobre un evento que ya no existe."""
    sid, event_id = await _first_turn(db_session, user)
    delete = FakeLlmClient(models=frozenset({"agente"}))
    delete.queue_result(
        _completion(
            "",
            tool_calls=[
                ToolCall(
                    id="tc-2",
                    name="calendar.delete_event",
                    arguments={"event_id": event_id, "confirmed": True},
                )
            ],
        )
    )
    delete.queue_result(_completion("Lo borré."))
    second = await _post(
        db_session,
        delete,
        "/v1/chat",
        user.id,
        {"text": "borralo", "mode": "productividad", "session_id": sid},
    )
    assert second.status_code == 200
    llm = _answer_llm("Dale, ¿para qué día?")

    resp = await _post(
        db_session,
        llm,
        "/v1/chat",
        user.id,
        {
            "text": "agendame el dentista",
            "mode": "productividad",
            "session_id": sid,
            "drop_last_turns": 2,
        },
    )

    assert resp.status_code == 200
    context, _ = _current_message(llm)
    assert _PREVIOUS not in context
    assert event_id not in context
    assert await _stored_actions(db_session, user, sid) == [None, None]


async def test_a_degraded_regenerate_leaves_the_record_in_place(
    db_session: AsyncSession, user: User
) -> None:
    """Un «Repetir» que degrada no reemplaza nada: el turno viejo queda con su registro, y
    el «Repetir» siguiente lo sigue arrastrando."""
    sid, event_id = await _first_turn(db_session, user)
    payload = {"text": _ASK, "mode": "productividad", "session_id": sid, "drop_last_turns": 1}
    degraded = FakeLlmClient(models=frozenset({"agente"}))
    degraded.queue_result(degraded_response(text="pausada", model_name="agente"))

    failed = await _post(db_session, degraded, "/v1/chat", user.id, payload)

    assert failed.status_code == 200
    assert failed.json()["finish_reason"] == "degraded"
    created = [("calendar.create_event", event_id, "created")]
    assert await _stored_actions(db_session, user, sid) == [None, created]

    llm = _answer_llm("Ya está agendado.")
    resp = await _post(db_session, llm, "/v1/chat", user.id, payload)
    assert resp.status_code == 200
    context, _ = _current_message(llm)
    assert f"calendar.create_event, ok, creado, id={event_id}" in context
    assert await _stored_actions(db_session, user, sid) == [None, created]


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_a_normal_turn_has_no_previous_version_line(
    db_session: AsyncSession, user: User, endpoint: str
) -> None:
    sid, event_id = await _first_turn(db_session, user)
    llm = _answer_llm("De nada.")

    resp = await _post(
        db_session,
        llm,
        endpoint,
        user.id,
        {"text": "gracias", "mode": "productividad", "session_id": sid},
    )

    assert resp.status_code == 200
    context, _ = _current_message(llm)
    assert _PREVIOUS not in context
    assert event_id not in context
    # El registro sigue donde estaba: al final del turno del modelo, en el historial.
    assert f"id={event_id}" in _history(llm)[-1]


async def test_a_regenerate_without_actions_has_no_previous_version_line(
    db_session: AsyncSession, user: User
) -> None:
    first = await _post(
        db_session,
        _answer_llm("Hola."),
        "/v1/chat",
        user.id,
        {"text": "hola", "mode": "productividad"},
    )
    assert first.status_code == 200
    sid = first.json()["session_id"]
    llm = _answer_llm("¡Hola!")

    resp = await _post(
        db_session,
        llm,
        "/v1/chat",
        user.id,
        {"text": "hola", "mode": "productividad", "session_id": sid, "drop_last_turns": 1},
    )

    assert resp.status_code == 200
    context, _ = _current_message(llm)
    assert _PREVIOUS not in context


@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_continue_over_a_replaced_exchange_carries_the_record_too(
    db_session: AsyncSession, user: User, endpoint: str
) -> None:
    """«Repetir» un «Seguí» (``continue`` con ``drop_last_turns: 1``): el contexto lleva el
    registro de lo reemplazado y, después, el pedido del botón, que cierra el bloque."""
    sid, event_id = await _first_turn(db_session, user)
    llm = _answer_llm("…y el viernes a las 9 te espera el dentista.")

    resp = await _post(
        db_session,
        llm,
        endpoint,
        user.id,
        {
            "text": _ASK,
            "mode": "productividad",
            "session_id": sid,
            "drop_last_turns": 1,
            "instruction": "continue",
            "continue_after": "Listo, agendado.",
        },
    )

    assert resp.status_code == 200
    context, person = _current_message(llm)
    assert person == _ASK
    record = context.index(f"calendar.create_event, ok, creado, id={event_id}")
    assert _PREVIOUS in context
    assert record < context.index("La persona tocó un botón")
