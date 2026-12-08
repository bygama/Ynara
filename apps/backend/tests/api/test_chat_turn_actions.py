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
from app.llm.schemas import CompletionResult, ToolCall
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
