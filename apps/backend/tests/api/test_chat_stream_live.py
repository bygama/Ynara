"""``POST /v1/chat/stream`` con streaming real (#598): integración con la DB de tests.

El ``FakeLlmClient`` re-emite los resultados programados como stream (o los chunks de
``queue_chunks``), así el endpoint ejercita el camino real: el tool loop va por
``stream``, cada tool emite su ``step`` y el ``done`` sale después del commit. Cubre:

- una vuelta con una tool real (``task.create_task``): ``step`` ``running`` y ``done``
  con solo el nombre, el texto previo a la tool como ``token`` retirado con ``discard``
  antes del ``step`` (#677), el final como ``token``, y lo que se guarda (la tarea y el
  turno del modelo, igual a lo que queda a la vista);
- un corte del proveedor a mitad del stream: ``done`` con ``finish_reason="degraded"``,
  y ni los turnos ni la escritura de la tool quedan guardados;
- el interruptor ``CHAT_STREAM_LIVE=false``: vuelve al stream cosmético de ADR-024.

Reusa los helpers de ``test_chat_stream.py``.
"""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.enums import TurnRole
from app.llm.clients.fakes import FakeLlmClient
from app.llm.errors import LlmUnavailableError
from app.llm.schemas import CompletionChunk, ToolCall
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from tests.api.test_chat_stream import (
    _bearer,
    _client,
    _completion,
    _delete_user,
    _deltas,
    _done,
    _parse_sse,
    _seed_user,
)

pytestmark = pytest.mark.integration

_TOOL = "task.create_task"


def _create_task_call() -> ToolCall:
    return ToolCall(id="tc-1", name=_TOOL, arguments={"title": "Comprar pan integral"})


async def _count(db_session: AsyncSession, table: str, user_id: uuid.UUID) -> int:
    result = await db_session.execute(
        text(f"SELECT count(*) FROM {table} WHERE user_id = :uid"),  # noqa: S608 - tabla fija
        {"uid": str(user_id)},
    )
    return int(result.scalar_one())


async def test_tool_steps_and_the_final_text_are_saved_as_shown(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    user_id = user.id
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _completion(
            text="Dale, la anoto.",
            finish_reason="tool_calls",
            tool_calls=[_create_task_call()],
            model_name="org/agent",
        )
    )
    fake.queue_result(_completion(text="Listo, quedó en tus tareas.", model_name="org/agent"))

    client = await _client(db_session, llm_client=fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_task:
            mock_task.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat/stream",
                    json={"text": "¿me anotás comprar pan?", "mode": "productividad"},
                    headers=_bearer(user_id),
                )

        assert resp.status_code == 200
        events = _parse_sse(resp.text)
        names = [name for (name, _) in events]
        steps = [d for (name, d) in events if name == "step"]
        assert steps == [
            {"tool": _TOOL, "status": "running"},
            {"tool": _TOOL, "status": "done"},
        ]
        # Orden: el texto previo a la tool, su discard, los step, el texto final y el done.
        first_step = names.index("step")
        assert "token" in names[:first_step]
        assert names[first_step - 1] == "discard"
        assert events[first_step - 1][1] == {}
        assert "token" in names[first_step + 2 :]
        assert names[-1] == "done"
        # Regla #4a: el step no lleva los argumentos de la tool.
        assert all("pan" not in str(d) for d in steps)

        # Lo que queda a la vista: los token después del discard.
        after_discard = events[names.index("discard") + 1 :]
        shown = "".join(_deltas(after_discard))
        assert shown == "Listo, quedó en tus tareas."

        done = _done(events)
        assert done["finish_reason"] == "stop"
        assert [a["name"] for a in done["actions"]] == [_TOOL]

        # Commit antes del done: la tarea y los dos turnos quedaron guardados, y el turno
        # del modelo es lo que la persona ve, sin el texto previo a la tool.
        assert await _count(db_session, "tasks", user_id) == 1
        turns = await ConversationTurnStore(db_session, user_id).list_for_session(
            uuid.UUID(done["session_id"])
        )
        assert [t.role for t in turns] == [TurnRole.USER, TurnRole.MODEL]
        assert turns[1].content == shown
        # Las dos vueltas fueron por stream; ninguna por complete.
        assert len(fake.stream_calls) == 2
        assert fake.complete_calls == []
    finally:
        app.dependency_overrides.clear()
        await _delete_user(db_session, user_id)


async def test_a_plain_request_is_confirmed_without_another_call(db_session: AsyncSession) -> None:
    """Pedido simple: el texto lo escribe el backend, y se ve y se guarda el mismo."""
    user = await _seed_user(db_session)
    user_id = user.id
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _completion(
            finish_reason="tool_calls", tool_calls=[_create_task_call()], model_name="org/agent"
        )
    )

    client = await _client(db_session, llm_client=fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_task:
            mock_task.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat/stream",
                    json={"text": "anotame comprar pan", "mode": "productividad"},
                    headers=_bearer(user_id),
                )

        events = _parse_sse(resp.text)
        # Lo que el modelo escribió antes de la tool se retira.
        names = [name for (name, _) in events]
        shown = "".join(_deltas(events[names.index("discard") + 1 :]))
        assert shown == "Listo, anoté «Comprar pan integral»."
        done = _done(events)
        assert done["finish_reason"] == "stop"
        assert [a["name"] for a in done["actions"]] == [_TOOL]
        assert await _count(db_session, "tasks", user_id) == 1
        turns = await ConversationTurnStore(db_session, user_id).list_for_session(
            uuid.UUID(done["session_id"])
        )
        assert [t.role for t in turns] == [TurnRole.USER, TurnRole.MODEL]
        assert turns[1].content == shown
        assert len(fake.stream_calls) == 1
        assert fake.complete_calls == []
    finally:
        app.dependency_overrides.clear()
        await _delete_user(db_session, user_id)


async def test_provider_cut_mid_stream_degrades_and_saves_nothing(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    user_id = user.id
    fake = FakeLlmClient(models=frozenset({"agente"}))
    # Vuelta 1: crea la tarea. Vuelta 2: empieza a escribir y el proveedor se corta.
    fake.queue_result(
        _completion(
            finish_reason="tool_calls", tool_calls=[_create_task_call()], model_name="org/agent"
        )
    )
    fake.queue_chunks([CompletionChunk(delta_text="Listo, "), LlmUnavailableError("corte")])

    client = await _client(db_session, llm_client=fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_task:
            mock_task.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat/stream",
                    json={"text": "¿me anotás comprar pan?", "mode": "productividad"},
                    headers=_bearer(user_id),
                )

        assert resp.status_code == 200
        events = _parse_sse(resp.text)
        done = _done(events)
        assert done["finish_reason"] == "degraded"
        assert done["actions"] == []
        # Turno degradado: ni la tarea (savepoint) ni los turnos quedan guardados, y no
        # se consolida.
        assert await _count(db_session, "tasks", user_id) == 0
        assert await _count(db_session, "conversation_turns", user_id) == 0
        mock_task.delay.assert_not_called()
    finally:
        app.dependency_overrides.clear()
        await _delete_user(db_session, user_id)


async def test_off_switch_goes_back_to_the_cosmetic_stream(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``CHAT_STREAM_LIVE=false``: el turno corre entero con ``complete`` y se re-trocea."""
    monkeypatch.setenv("CHAT_STREAM_LIVE", "false")
    get_settings.cache_clear()
    user = await _seed_user(db_session)
    user_id = user.id
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _completion(finish_reason="tool_calls", tool_calls=[_create_task_call()], model_name="m")
    )
    fake.queue_result(_completion(text="Listo, anotada.", model_name="m"))

    client = await _client(db_session, llm_client=fake)
    try:
        with patch("app.services.chat.consolidate_turn") as mock_task:
            mock_task.delay = MagicMock()
            async with client:
                resp = await client.post(
                    "/v1/chat/stream",
                    json={"text": "¿me anotás comprar pan?", "mode": "productividad"},
                    headers=_bearer(user_id),
                )

        events = _parse_sse(resp.text)
        assert "".join(_deltas(events)) == "Listo, anotada."
        assert "step" not in [name for (name, _) in events]
        assert _done(events)["finish_reason"] == "stop"
        assert fake.stream_calls == []
        assert len(fake.complete_calls) == 2
    finally:
        app.dependency_overrides.clear()
        monkeypatch.delenv("CHAT_STREAM_LIVE")
        get_settings.cache_clear()
        await _delete_user(db_session, user_id)
