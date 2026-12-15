"""Cada turno del chat deja una línea ``turn_trace`` con ids y números (regla #4a).

Por ``/v1/chat/stream`` con una tool: la traza lleva la tool con su duración, el tiempo
hasta el primer texto y los tokens; nada del texto del usuario ni de la respuesta.
``integration``: el endpoint commitea contra la DB de tests.
"""

from __future__ import annotations

import json
import logging
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_llm_client
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.resilient import ResilientClient
from app.llm.schemas import ToolCall
from app.main import app
from app.models.user import User
from tests.api.test_chat_turn_actions import _bearer, _client, _completion

pytestmark = pytest.mark.integration


async def test_stream_turn_logs_a_trace_without_content(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    # El ``fileConfig`` de alembic (tests de migraciones en la misma corrida) deshabilita
    # los loggers que ya existían.
    monkeypatch.setattr(logging.getLogger("app.services.turn_trace"), "disabled", False)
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
    # Detrás del ``ResilientClient``, como en producción: anota los tramos de cada llamada.
    resilient = ResilientClient(ClientPool([fake], FirstHealthy()))
    app.dependency_overrides[get_llm_client] = lambda: resilient
    try:
        with (
            patch("app.services.chat.consolidate_turn") as mock_cons,
            caplog.at_level(logging.INFO, logger="app.services.turn_trace"),
        ):
            mock_cons.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat/stream",
                    json={"text": "agendame café con Lucía", "mode": "productividad"},
                    headers=_bearer(user.id),
                )
        assert resp.status_code == 200

        [record] = [r for r in caplog.records if r.name == "app.services.turn_trace"]
        message = record.getMessage()
        assert "Café" not in message
        assert "café" not in message
        trace = json.loads(message.split(" ", 1)[1])
        assert trace["user_id"] == str(user.id)
        assert trace["mode"] == "productividad"
        assert trace["calls"] == 2
        assert trace["prompt_tokens"] == 20
        assert trace["history_loaded"] == 0
        assert trace["history_trimmed"] == 0
        [tool] = trace["tools"]
        assert tool["name"] == "calendar.create_event"
        assert tool["status"] == "ok"
        assert isinstance(tool["ms"], int)
        assert isinstance(trace["first_token_ms"], int)
        # Los tramos del turno: preparación, embedding del mensaje y las dos llamadas.
        assert isinstance(trace["prep_ms"], int)
        assert trace["classifier_ms"] is None  # modo explícito, sin clasificador
        assert trace["embed_status"] == "ok"
        assert isinstance(trace["embed_ms"], int)
        assert trace["llm_attempts"] == [1, 1]
        assert all(isinstance(ms, int) for ms in trace["llm_first_chunk_ms"])
        # Mismo origen: la preparación va antes del primer texto, y el turno lo contiene.
        assert trace["prep_ms"] <= trace["first_token_ms"] <= trace["turn_ms"]
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()


async def test_auto_turn_traces_the_classifier_apart(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Por ``/v1/chat`` con «Automático»: el clasificador va en ``classifier_ms``.

    Sus llamadas no son del turno: ``llm_attempts`` lleva solo la respuesta (un
    ``complete``, sin primer chunk) y ``prep_ms`` cierra en ella, no en el clasificador.
    """
    monkeypatch.setattr(logging.getLogger("app.services.turn_trace"), "disabled", False)
    user = User()
    db_session.add(user)
    await db_session.flush()
    fake = FakeLlmClient(models=frozenset({"agente", "conversacional"}))
    fake.queue_result(_completion("estudio"))
    fake.queue_result(_completion("Te lo explico."))

    client = _client(db_session, fake)
    resilient = ResilientClient(ClientPool([fake], FirstHealthy()))
    app.dependency_overrides[get_llm_client] = lambda: resilient
    try:
        with (
            patch("app.services.chat.consolidate_turn") as mock_cons,
            caplog.at_level(logging.INFO, logger="app.services.turn_trace"),
        ):
            mock_cons.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat",
                    json={"text": "explicame derivadas", "mode": "auto"},
                    headers=_bearer(user.id),
                )
        assert resp.status_code == 200

        [record] = [r for r in caplog.records if r.name == "app.services.turn_trace"]
        trace = json.loads(record.getMessage().split(" ", 1)[1])
        assert trace["mode"] == "estudio"
        assert trace["classifier_calls"] == 1
        assert isinstance(trace["classifier_ms"], int)
        assert trace["llm_attempts"] == [1]
        assert trace["llm_first_chunk_ms"] == [None]
        assert trace["classifier_ms"] <= trace["prep_ms"] <= trace["turn_ms"]
    finally:
        app.dependency_overrides.clear()
        await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
        await db_session.commit()
