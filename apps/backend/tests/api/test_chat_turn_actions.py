"""El modelo recuerda lo que hicieron sus tools en turnos anteriores (``actions``).

Reproduce el bug: crear un evento, borrarlo en el turno siguiente y, en el tercero, que
el historial del modelo diga las dos cosas. Antes, el historial solo tenía el texto
(«Listo, agendado»), el modelo listaba la agenda, no encontraba el evento y se
disculpaba por confirmar acciones que «no ejecutó».

El segundo turno va por ``/v1/chat/stream`` para cubrir los dos caminos que persisten
turnos. Y ninguna respuesta a un cliente lleva el registro: ni la del turno, ni el
detalle de la sesión, ni el export de la cuenta.

``integration``: corre contra la DB de tests y el endpoint commitea, así que cada test
borra su ``User`` al final.
"""

from __future__ import annotations

import json
import uuid
from unittest.mock import MagicMock, patch

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_embedder, get_llm_client, get_reranker
from app.core.security import create_access_token
from app.enums import TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.schemas import ChatResponse, CompletionResult, ToolCall
from app.llm.tool_loop import _ACTIONS_DONE_TEXT
from app.main import app
from app.models.conversation_turn import ConversationTurn
from app.models.user import User
from app.services.turn_actions import ACTIONS_LINE_PREFIX

pytestmark = pytest.mark.integration


def _completion(text: str, *, tool_calls: list[ToolCall] | None = None) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="tool_calls" if tool_calls else "stop",
        tool_calls=tool_calls or [],
        prompt_tokens=10,
        completion_tokens=5,
        model_name="org/agent",
        latency_ms=1.0,
    )


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _client(db_session: AsyncSession, fake: FakeLlmClient) -> httpx.AsyncClient:
    async def _override_db():  # type: ignore[no-untyped-def]
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_llm_client] = lambda: fake
    app.dependency_overrides[get_embedder] = FakeEmbeddingClient
    app.dependency_overrides[get_reranker] = FakeReranker
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _sse_done(raw: str) -> dict:
    for block in raw.replace("\r\n", "\n").split("\n\n"):
        lines = block.split("\n")
        if "event: done" in lines:
            data = next(line for line in lines if line.startswith("data:"))
            return json.loads(data[len("data:") :].strip())
    raise AssertionError("sin evento done")


def _sse_text(raw: str) -> str:
    """El texto que vio el cliente: los ``delta`` de los ``token`` en orden."""
    deltas: list[str] = []
    for block in raw.replace("\r\n", "\n").split("\n\n"):
        lines = block.split("\n")
        if "event: token" in lines:
            data = next(line for line in lines if line.startswith("data:"))
            deltas.append(json.loads(data[len("data:") :].strip())["delta"])
    return "".join(deltas)


async def test_next_turn_history_carries_create_and_delete_records(
    db_session: AsyncSession,
) -> None:
    user = User()
    db_session.add(user)
    await db_session.flush()
    fake = FakeLlmClient(models=frozenset({"agente"}))

    create = ToolCall(
        id="tc-1",
        name="calendar.create_event",
        arguments={"title": "Café con Lucía", "start_at": "2026-12-10T10:00:00-03:00"},
    )
    fake.queue_result(_completion("", tool_calls=[create]))
    fake.queue_result(_completion("Listo, agendado el café."))

    client = _client(db_session, fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_cons:
            mock_cons.delay = MagicMock()
            async with client:
                first = await client.post(
                    "/v1/chat",
                    json={"text": "agendame café con Lucía el jueves 10", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
                assert first.status_code == 200
                body = first.json()
                session_id = body["session_id"]
                event_id = body["actions"][0]["result"]["id"]
                assert ACTIONS_LINE_PREFIX not in body["text"]

                delete = ToolCall(
                    id="tc-2",
                    name="calendar.delete_event",
                    arguments={"event_id": event_id, "confirmed": True},
                )
                fake.queue_result(_completion("", tool_calls=[delete]))
                fake.queue_result(_completion("Listo, lo borré."))
                second = await client.post(
                    "/v1/chat/stream",
                    json={
                        "text": "borralo",
                        "mode": "productividad",
                        "session_id": session_id,
                    },
                    headers=_bearer(user.id),
                )
                assert second.status_code == 200
                assert ACTIONS_LINE_PREFIX not in second.text
                assert _sse_done(second.text)["actions"][0]["name"] == "calendar.delete_event"

                fake.queue_result(_completion("No, ya no está: lo borré antes."))
                third = await client.post(
                    "/v1/chat",
                    json={
                        "text": "¿sigue el café?",
                        "mode": "productividad",
                        "session_id": session_id,
                    },
                    headers=_bearer(user.id),
                )
                assert third.status_code == 200

                detail = await client.get(f"/v1/sessions/{session_id}", headers=_bearer(user.id))
                export = await client.get("/v1/users/me/export", headers=_bearer(user.id))

        # Lo guardado: solo el turno del modelo con tools lleva actions, sin contenido.
        rows = (
            await db_session.execute(
                select(ConversationTurn.seq, ConversationTurn.role, ConversationTurn.actions)
                .where(ConversationTurn.session_id == uuid.UUID(session_id))
                .order_by(ConversationTurn.seq)
            )
        ).all()
        assert [(r.seq, r.role) for r in rows] == [
            (0, TurnRole.USER),
            (1, TurnRole.MODEL),
            (2, TurnRole.USER),
            (3, TurnRole.MODEL),
            (4, TurnRole.USER),
            (5, TurnRole.MODEL),
        ]
        assert rows[1].actions == [
            {"name": "calendar.create_event", "status": "ok", "id": event_id, "effect": "created"}
        ]
        assert rows[3].actions == [
            {"name": "calendar.delete_event", "status": "ok", "id": event_id, "effect": "deleted"}
        ]
        assert [r.actions for r in rows if r.seq not in (1, 3)] == [None, None, None, None]
        assert "Café" not in json.dumps([r.actions for r in rows])

        # El historial del tercer turno dice qué se creó y qué se borró.
        history = fake.complete_calls[-1]["messages"]
        assistant = [m.content for m in history if m.role == "assistant"]
        assert assistant[0] == (
            "Listo, agendado el café.\n\n"
            f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id={event_id}]"
        )
        assert assistant[1] == (
            "Listo, lo borré.\n\n"
            f"{ACTIONS_LINE_PREFIX}calendar.delete_event, ok, borrado, id={event_id}]"
        )

        # Nada de eso llega a un cliente.
        assert ACTIONS_LINE_PREFIX not in third.text
        assert detail.status_code == 200
        assert ACTIONS_LINE_PREFIX not in detail.text
        assert export.status_code == 200
        assert ACTIONS_LINE_PREFIX not in export.text
        assert '"actions"' not in export.text
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


async def test_an_echoed_actions_line_is_not_shown_nor_saved(db_session: AsyncSession) -> None:
    """El modelo imita la línea del registro de su historial: no llega al cliente ni a la DB.

    Primer turno con una tool (el historial del segundo ya trae el registro). En el
    segundo, por ``/v1/chat/stream``, el modelo repite la línea con una viñeta; en el
    tercero, por ``/v1/chat``, la repite tal cual. Ninguna sale en los ``token`` ni en la
    respuesta, y el turno guardado tiene solo el texto.
    """
    user = User()
    db_session.add(user)
    await db_session.flush()
    fake = FakeLlmClient(models=frozenset({"agente"}))

    create = ToolCall(
        id="tc-1",
        name="calendar.create_event",
        arguments={"title": "Dentista", "start_at": "2026-12-11T09:00:00-03:00"},
    )
    fake.queue_result(_completion("", tool_calls=[create]))
    fake.queue_result(_completion("Agendado."))

    client = _client(db_session, fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_cons:
            mock_cons.delay = MagicMock()
            async with client:
                first = await client.post(
                    "/v1/chat",
                    json={"text": "agendame el dentista el viernes", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
                assert first.status_code == 200
                session_id = first.json()["session_id"]
                event_id = first.json()["actions"][0]["result"]["id"]
                echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id={event_id}]"

                fake.queue_result(_completion(f"Sí, quedó agendado.\n\n- {echo}"))
                second = await client.post(
                    "/v1/chat/stream",
                    json={"text": "¿quedó?", "mode": "productividad", "session_id": session_id},
                    headers=_bearer(user.id),
                )
                assert second.status_code == 200

                fake.queue_result(_completion(f"{echo}\nTodo en orden."))
                third = await client.post(
                    "/v1/chat",
                    json={"text": "gracias", "mode": "productividad", "session_id": session_id},
                    headers=_bearer(user.id),
                )
                assert third.status_code == 200

                detail = await client.get(f"/v1/sessions/{session_id}", headers=_bearer(user.id))

        assert "Registro interno" not in second.text
        assert _sse_text(second.text) == "Sí, quedó agendado.\n\n"
        assert third.json()["text"] == "Todo en orden."
        assert detail.status_code == 200
        assert "Registro interno" not in detail.text

        # El historial del tercer turno: el segundo, guardado sin el eco y sin acciones.
        history = fake.complete_calls[-1]["messages"]
        assistant = [m.content for m in history if m.role == "assistant"]
        assert assistant[1] == "Sí, quedó agendado."
        assert sum(ACTIONS_LINE_PREFIX in content for content in assistant) == 1
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


@pytest.mark.parametrize("path", ["/v1/chat", "/v1/chat/stream"])
async def test_an_echo_only_reply_after_a_tool_still_saves_the_turn(
    db_session: AsyncSession, path: str
) -> None:
    """Tras una tool, el modelo responde solo con el eco del registro.

    Ese texto cuenta como vacío dentro del tool loop: va al rescate y, si el rescate
    también es solo el eco, al acuse. El turno se guarda con su acción (el evento ya se
    escribió) y la persona ve una respuesta, no un texto vacío.
    """
    user = User()
    db_session.add(user)
    await db_session.flush()
    fake = FakeLlmClient(models=frozenset({"agente"}))
    create = ToolCall(
        id="tc-1",
        name="calendar.create_event",
        arguments={"title": "Dentista", "start_at": "2026-12-11T09:00:00-03:00"},
    )
    echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=x]"
    fake.queue_result(_completion("", tool_calls=[create]))
    fake.queue_result(_completion(echo))
    fake.queue_result(_completion(f"> {echo}"))

    client = _client(db_session, fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_cons:
            mock_cons.delay = MagicMock()
            async with client:
                response = await client.post(
                    path,
                    json={"text": "agendame el dentista", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert response.status_code == 200
        if path == "/v1/chat":
            body = response.json()
            shown = body["text"]
        else:
            body = _sse_done(response.text)
            shown = _sse_text(response.text)
        assert shown == _ACTIONS_DONE_TEXT
        assert "Registro interno" not in response.text

        rows = (
            await db_session.execute(
                select(ConversationTurn.role, ConversationTurn.actions)
                .where(ConversationTurn.session_id == uuid.UUID(body["session_id"]))
                .order_by(ConversationTurn.seq)
            )
        ).all()
        assert [r.role for r in rows] == [TurnRole.USER, TurnRole.MODEL]
        assert rows[1].actions[0]["name"] == "calendar.create_event"
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


def _route_returning(text_out: str, actions: list[dict[str, object]]):  # type: ignore[no-untyped-def]
    """Un ``route()`` que devuelve un turno no degradado con ``text_out`` y ``actions``.

    Con ``events`` avisa los ``step`` de las tools, como el tool loop real: así el stream
    arranca en vivo y el texto del servidor tiene que salir como ``token``.
    """

    async def fake_route(request, *, events=None, **_kwargs):  # type: ignore[no-untyped-def]
        if events is not None:
            for action in actions:
                await events.step(str(action["name"]), "running")
                await events.step(str(action["name"]), "done")
        return ChatResponse(
            text=text_out,
            actions=actions,
            session_id=request.session_id,
            finish_reason="stop",
        )

    return fake_route


@pytest.mark.parametrize("path", ["/v1/chat", "/v1/chat/stream"])
async def test_an_empty_reply_with_lasting_actions_still_saves_the_turn(
    db_session: AsyncSession, path: str
) -> None:
    """Un turno no degradado que dejó un efecto pero volvió sin texto (#650).

    El efecto se commitea igual, así que el turno se guarda con su registro y el acuse
    del servidor; la persona ve ese mismo acuse, en ``/chat`` y en el stream.
    """
    user = User()
    db_session.add(user)
    await db_session.flush()
    event_id = str(uuid.uuid4())
    created = {
        "id": "tc-1",
        "name": "calendar.create_event",
        "arguments": {},
        "result": {"id": event_id},
    }
    client = _client(db_session, FakeLlmClient(models=frozenset({"agente"})))
    try:
        with (
            patch("app.services.chat.route", _route_returning("", [created])),
            patch("app.services.chat.consolidate_turn") as mock_cons,
        ):
            mock_cons.delay = MagicMock()
            async with client:
                response = await client.post(
                    path,
                    json={"text": "agendame el dentista", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert response.status_code == 200
        if path == "/v1/chat":
            body = response.json()
            shown = body["text"]
        else:
            body = _sse_done(response.text)
            shown = _sse_text(response.text)
        assert shown == _ACTIONS_DONE_TEXT

        rows = (
            await db_session.execute(
                select(ConversationTurn.role, ConversationTurn.actions)
                .where(ConversationTurn.session_id == uuid.UUID(body["session_id"]))
                .order_by(ConversationTurn.seq)
            )
        ).all()
        assert [r.role for r in rows] == [TurnRole.USER, TurnRole.MODEL]
        saved = rows[1].actions[0]
        assert (saved["name"], saved["id"], saved["effect"]) == (
            "calendar.create_event",
            event_id,
            "created",
        )
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


@pytest.mark.parametrize("path", ["/v1/chat", "/v1/chat/stream"])
async def test_an_empty_reply_after_a_memory_add_saves_the_turn_and_consolidates(
    db_session: AsyncSession, path: str
) -> None:
    """Un turno sin texto cuya única acción es un ``memory.add`` ok se guarda (#655).

    El ``memory.add`` no es un efecto de fila: la escritura la hace la consolidación del
    turno. Sin turno guardado no se encola, y lo que la tool dijo que iba a recordar se
    perdía. La persona ve el acuse del servidor, en ``/chat`` y en el stream.
    """
    user = User()
    db_session.add(user)
    await db_session.flush()
    added = {
        "id": "tc-1",
        "name": "memory.add",
        "arguments": {"content": "Va al dentista los martes"},
        "result": {"status": "ok", "action": "memory.add", "detail": "Anotado en tu memoria."},
    }
    client = _client(db_session, FakeLlmClient(models=frozenset({"agente"})))
    try:
        with (
            patch("app.services.chat.route", _route_returning("", [added])),
            patch("app.services.chat.consolidate_turn") as mock_cons,
        ):
            mock_cons.delay = MagicMock()
            async with client:
                response = await client.post(
                    path,
                    json={
                        "text": "acordate que voy al dentista los martes",
                        "mode": "productividad",
                    },
                    headers=_bearer(user.id),
                )
        assert response.status_code == 200
        if path == "/v1/chat":
            body = response.json()
            shown = body["text"]
        else:
            body = _sse_done(response.text)
            shown = _sse_text(response.text)
        assert shown == _ACTIONS_DONE_TEXT

        rows = (
            await db_session.execute(
                select(ConversationTurn.role, ConversationTurn.seq, ConversationTurn.actions)
                .where(ConversationTurn.session_id == uuid.UUID(body["session_id"]))
                .order_by(ConversationTurn.seq)
            )
        ).all()
        assert [r.role for r in rows] == [TurnRole.USER, TurnRole.MODEL]
        assert rows[1].actions == [{"name": "memory.add", "status": "ok"}]
        mock_cons.delay.assert_called_once()
        assert mock_cons.delay.call_args.kwargs["turn_seq"] == rows[0].seq
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


async def test_an_empty_reply_after_a_failed_memory_add_saves_nothing(
    db_session: AsyncSession,
) -> None:
    """Un ``memory.add`` que falló no deja nada que consolidar: el turno sigue sin guardarse."""
    user = User()
    db_session.add(user)
    await db_session.flush()
    failed = {
        "id": "tc-1",
        "name": "memory.add",
        "arguments": {},
        "result": {"error": {"code": "invalid_arguments", "message": "x"}},
    }
    client = _client(db_session, FakeLlmClient(models=frozenset({"agente"})))
    try:
        with (
            patch("app.services.chat.route", _route_returning("", [failed])),
            patch("app.services.chat.consolidate_turn") as mock_cons,
        ):
            mock_cons.delay = MagicMock()
            async with client:
                response = await client.post(
                    "/v1/chat",
                    json={"text": "acordate de esto", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert response.status_code == 200
        body = response.json()
        assert body["text"] == ""
        rows = (
            await db_session.execute(
                select(ConversationTurn.id).where(
                    ConversationTurn.session_id == uuid.UUID(body["session_id"])
                )
            )
        ).all()
        assert rows == []
        mock_cons.delay.assert_not_called()
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


async def test_an_empty_reply_without_lasting_actions_saves_nothing(
    db_session: AsyncSession,
) -> None:
    """Sin un efecto que dure (la tool falló), un turno sin texto sigue sin guardarse."""
    user = User()
    db_session.add(user)
    await db_session.flush()
    failed = {
        "id": "tc-1",
        "name": "calendar.create_event",
        "arguments": {},
        "result": {"error": {"code": "invalid_args", "message": "x"}},
    }
    client = _client(db_session, FakeLlmClient(models=frozenset({"agente"})))
    try:
        with (
            patch("app.services.chat.route", _route_returning("", [failed])),
            patch("app.services.chat.consolidate_turn") as mock_cons,
        ):
            mock_cons.delay = MagicMock()
            async with client:
                response = await client.post(
                    "/v1/chat",
                    json={"text": "agendame el dentista", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert response.status_code == 200
        body = response.json()
        assert body["text"] == ""
        rows = (
            await db_session.execute(
                select(ConversationTurn.id).where(
                    ConversationTurn.session_id == uuid.UUID(body["session_id"])
                )
            )
        ).all()
        assert rows == []
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()
