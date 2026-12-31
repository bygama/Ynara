"""La confirmación que escribe el backend: qué dice y cuándo le deja la respuesta al modelo."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest

from app.core.constants import APP_TIMEZONE
from app.enums import Mode
from app.llm import router
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import load_llm_config
from app.llm.confirmations import confirmation
from app.llm.context import MemoryContext
from app.llm.schemas import ChatMessage, ChatRequest, CompletionResult, ToolCall
from app.llm.tool_loop import ToolLoopResult, run_tool_loop
from app.llm.tools.registry import ToolRegistry, default_registry

_NOW = datetime(2026, 12, 30, 10, 0, tzinfo=ZoneInfo(APP_TIMEZONE))
_EVENT = {
    "id": "1",
    "title": "Reunión con Ana",
    "start_at": "2026-12-31T18:00:00Z",
    "duration_min": 60,
    "all_day": False,
    "location": None,
    "recurrence": None,
}
_TASK = {"id": "2", "title": "Comprar pan", "scheduled_at": None, "status": "pending"}
_REMINDER = {"id": "3", "text": "Sacar la basura", "remind_at": "2027-01-04T01:00:00Z"}
_ASK = "agendame reunión con Ana mañana de 15 a 16"


def _did(name: str, result: dict[str, Any], **arguments: object) -> dict[str, object]:
    return {"id": "t", "name": name, "arguments": arguments, "result": result}


def _created(**changes: object) -> dict[str, object]:
    return _did("calendar.create_event", {**_EVENT, "created": True, **changes})


def _say(*actions: dict[str, object], request: str = _ASK) -> str | None:
    return confirmation(actions, request=request, now=_NOW, tz=APP_TIMEZONE)


_LISTED = _did("calendar.list_events", {"events": [_EVENT]})


_MOVED = _did("calendar.update_event", {**_EVENT, "changed": True}, event_id="1", start_at="x")
_ERASED = _did("calendar.delete_event", {"deleted": _EVENT}, event_id="1", confirmed=True)
_DONE = _did("task.complete_task", {**_TASK, "status": "done", "changed": True}, task_id="2")


@pytest.mark.parametrize(
    ("request_", "action", "text"),
    [
        (_ASK, _created(), "Listo, agendé «Reunión con Ana» para mañana de 15:00 a 16:00."),
        (
            "Mañana a las 3 de la tarde tengo reunión con Ana en Palermo, agendala",
            _created(location="Palermo"),
            "Listo, agendé «Reunión con Ana» para mañana a las 15:00. Lugar: Palermo. "
            "Le puse una hora de duración.",
        ),
        (
            "agendame una reunión con Ana el jueves 31 de diciembre 15:00 hs, 1 hora",
            _created(),
            "Listo, agendé «Reunión con Ana» para mañana de 15:00 a 16:00.",
        ),
        (
            "agendá el cumple de Sofi el 14 de mayo",
            _created(
                title="Cumple de Sofi",
                start_at="2027-05-14T03:00:00Z",
                all_day=True,
                duration_min=1440,
            ),
            "Listo, agendé «Cumple de Sofi» para el viernes 14 de mayo de 2027, todo el día.",
        ),
        (
            "pasá la reunión con Ana a las 15",
            _MOVED,
            "Listo, «Reunión con Ana» quedó para mañana de 15:00 a 16:00.",
        ),
        (
            "borrá la reunión con Ana",
            _ERASED,
            "Listo, borré «Reunión con Ana», que era para mañana de 15:00 a 16:00.",
        ),
        (
            "anotame comprar pan",
            _did("task.create_task", {**_TASK, "created": True}),
            "Listo, anoté «Comprar pan».",
        ),
        (
            "sumá a mis tareas: comprar pan",
            _did("task.create_task", {**_TASK, "created": True}),
            "Listo, anoté «Comprar pan».",
        ),
        ("tachá comprar pan", _DONE, "Listo, taché «Comprar pan»."),
        (
            "borrá la tarea de comprar pan",
            _did(
                "task.delete_task", {"deleted": {**_TASK, "scheduled_at": "2027-01-05T12:00:00Z"}}
            ),
            "Listo, borré la tarea «Comprar pan», que era para el martes 5 de enero de 2027 a las "
            "09:00.",
        ),
        (
            "agendame fútbol 5 esta noche a las 9",
            _created(title="Fútbol 5", start_at="2026-12-31T00:00:00Z"),
            "Listo, agendé «Fútbol 5» para hoy a las 21:00. Le puse una hora de duración.",
        ),
        (
            "borrá la tarea de comprar pan",
            _did("task.delete_task", {"deleted": _TASK}, task_id="2", confirmed=True),
            "Listo, borré la tarea «Comprar pan».",
        ),
        (
            "haceme acordar de sacar la basura el domingo a las 22",
            _did("reminder.set", {**_REMINDER, "created": True}),
            "Listo, anoté el recordatorio «Sacar la basura» para el domingo 3 de enero de 2027 "
            "a las 22:00.",
        ),
        (
            "pasame el recordatorio de sacar la basura a la 1",
            _did(
                "reminder.update",
                {**_REMINDER, "remind_at": "2026-12-31T04:00:00Z", "changed": True},
                reminder_id="3",
                when="x",
            ),
            "Listo, el recordatorio «Sacar la basura» quedó para mañana a la 01:00.",
        ),
        (
            "cancelá el recordatorio de sacar la basura",
            _did("reminder.cancel", {"deleted": _REMINDER}, reminder_id="3", confirmed=True),
            "Listo, cancelé el recordatorio «Sacar la basura», que era para el domingo 3 de enero "
            "de 2027 a las 22:00.",
        ),
    ],
)
def test_says_what_was_saved(request_: str, action: dict[str, Any], text: str) -> None:
    assert _say(action, request=request_) == text


@pytest.mark.parametrize(
    "rest",
    [
        " y recordame llevar la carpeta",
        ", me da el tiempo?",
        ", tengo algo antes",
        "?",
        ", está bien",
        ". Gracias, ¿qué llevo?",
        ", recordámelo una hora antes",
        " con alarma",
        ", haceme acordar",
        " y avisame",
        ", invitala",
        ", mandale la invitación por mail",
        " en color rojo",
        " q llevo",
        " xq me lo pidió",
        " tmb pan",
        ", llamada con Juan a las 18",
        " + gimnasio",
        " después gimnasio",
        " todos los martes",
        " los jueves",
        " en el hospital",
        " por el juicio",
        ", 2 horas",
        "\ngracias",
    ],
)
def test_one_word_too_many_is_for_the_model(rest: str) -> None:
    ask = "agendame reunión con Ana mañana a las 15"
    assert _say(_created(), request=ask) is not None
    assert _say(_created(), request=ask + rest) is None


@pytest.mark.parametrize(
    ("request_", "action"),
    [
        # La hora la puso el modelo.
        ("agendame una reunión con Ana mañana", _created()),
        ("agendame reunión con Ana mañana a la tarde", _created()),
        ("agendame reunión con Ana el 31 de diciembre", _created()),
        ("agendame reunión con Ana mañana a las 3", _created()),
        ("pasá la reunión con Ana a la tarde", _MOVED),
        (
            "anotame comprar 2 kilos de pan mañana",
            _did(
                "task.create_task",
                {
                    **_TASK,
                    "title": "Comprar 2 kilos de pan",
                    "scheduled_at": "2026-12-31T12:00:00Z",
                    "created": True,
                },
            ),
        ),
        # La acción no es la que pidió, o falta otra.
        ("pasame la tarea de comprar pan al viernes", _did("task.delete_task", {"deleted": _TASK})),
        ("reemplazá la reunión con Ana por una con Juan", _ERASED),
        ("borrá la reunión con Ana, agendame gimnasio", _ERASED),
        ("borrá todo lo de mañana", _ERASED),
        ("borrá las reuniones de mañana", _ERASED),
        ("la de mañana", _ERASED),
        ("dale", _created()),
        ("pasá la reunión con Ana a las 15", _created()),
        ("reabrí la tarea de comprar pan", _DONE),
        ("no compré el pan todavía", _DONE),
        (
            "marcá comprar pan",
            _did("task.complete_task", {**_TASK, "status": "pending", "changed": True}),
        ),
        (
            "anotame comprar pan",
            _did("task.create_task", {**_TASK, "created": True}, title="x", priority="alta"),
        ),
        # Un momento difícil: que conteste el modelo.
        (
            "agendame el velorio de mi viejo mañana a las 15",
            _created(title="Velorio de mi viejo"),
        ),
        (
            "anotame regalar todas mis cosas",
            _did(
                "task.create_task", {**_TASK, "title": "Regalar todas mis cosas", "created": True}
            ),
        ),
        # Pidió varias.
        ("borrá la agenda de mañana", _ERASED),
        ("borrá lo de mañana", _ERASED),
        ("tachá las tareas", _DONE),
        ("completá la lista", _DONE),
        ("agendame reunión con Ana hoy a las 15, mañana a las 15", _created()),
        ("agendame reunión con Ana mañana a las 15, a las 16", _created()),
        ("agendame reunión con Ana desde mañana a las 15", _created()),
        (
            "agendame cena con los chicos los viernes a las 21",
            _created(title="Cena con los chicos", start_at="2027-01-02T00:00:00Z"),
        ),
        # Una fecha que no se guardó.
        ("anotame comprar pan mañana", _did("task.create_task", {**_TASK, "created": True})),
        (
            "anotame comprar pan el viernes",
            _did("task.create_task", {**_TASK, "title": "Comprar pan el viernes", "created": True}),
        ),
        # Un número que coincide con otra cosa.
        ("agendame reunión con Ana del 31 al 16 de diciembre a las 15", _created()),
        ("agendame reunión con Ana el 16 a las 15", _created()),
        ("agendame reunión con Ana mañana a las 15, 15 minutos", _created()),
        (
            "agendame fútbol 5 del 31 al 5 a las 15",
            _created(title="Fútbol 5"),
        ),
        # Todo el día, y dijo cuándo.
        (
            "agendame el cumple de Sofi mañana a la noche",
            _created(title="Cumple de Sofi", all_day=True, duration_min=1440),
        ),
        (
            "agendame el cumple de Sofi esta noche",
            _created(
                title="Cumple de Sofi",
                start_at="2026-12-30T03:00:00Z",
                all_day=True,
                duration_min=1440,
            ),
        ),
        # No es el día que dijo, o ya pasó.
        (
            "agendame reunión con Ana mañana a las 15",
            _created(start_at="2027-01-05T18:00:00Z"),
        ),
        (
            "borrá la tarea de comprar pan de mañana",
            _did(
                "task.delete_task", {"deleted": {**_TASK, "scheduled_at": "2027-01-05T12:00:00Z"}}
            ),
        ),
        ("agendame reunión con Ana el viernes a las 15", _created()),
        ("agendame reunión con Ana hoy a las 15", _created()),
        ("agendame reunión con Ana hoy a las 9", _created(start_at="2026-12-30T12:00:00Z")),
        ("agendame reunión con Ana del 5 al 12 de enero", _created()),
        ("agendame reunión con Ana a las 15 " + "en la agenda " * 9, _created()),
        ("", _created()),
    ],
)
def test_a_request_that_does_not_match_is_for_the_model(
    request_: str, action: dict[str, Any]
) -> None:
    assert _say(action, request=request_) is None


@pytest.mark.parametrize(
    "action",
    [
        _created(created=False),
        _created(recurrence=["RRULE:FREQ=WEEKLY"]),
        _created(time_zone="Europe/Madrid"),
        _created(title=" "),
        _created(title="**Reunión** con Ana"),
        _created(location="x " * 60),
        _created(duration_min=90),
        _created(duration_min=600),
        _did("calendar.create_event", {"error": {"code": "x"}}),
        _did("calendar.create_event", {"status": "confirmation_required", "created": False}),
        _did("memory.delete", {"id": "9", "deleted": True}),
        _LISTED,
    ],
)
def test_anything_unusual_is_for_the_model(action: dict[str, Any]) -> None:
    assert _say(action, request="agendame reunión con Ana mañana a las 15") is None


@pytest.mark.parametrize("at", ["0001-01-01T00:00:00+14:00", "9999-12-31T21:30:00-03:00"])
def test_a_date_at_the_edge_does_not_break_the_turn(at: str) -> None:
    assert _say(_created(start_at=at)) is None


def test_what_can_come_before() -> None:
    ask = "pasá la reunión con Ana a las 15"
    cut = _did("calendar.list_events", {"events": [_EVENT], "note": "no se revisó todo"})
    other = {**_EVENT, "id": "7", "title": "Dentista"}
    busy = _did("calendar.list_events", {"events": [_EVENT, other]})
    assert _say(_LISTED, _MOVED, request=ask) is not None
    assert _say(cut, _MOVED, request=ask) is None
    # Hay otra cosa ese día: puede pisarse.
    assert _say(busy, _MOVED, request=ask) is None
    assert _say(_MOVED, _MOVED, request=ask) is None
    assert _say(_LISTED, _created()) is None
    assert _say() is None


class _Create:
    name = "calendar.create_event"
    namespace = "calendar"
    description = "x"
    parameters: dict[str, object] = {"type": "object", "properties": {}}  # noqa: RUF012

    async def execute(self, _arguments: dict[str, object]) -> dict[str, object]:
        return {**_EVENT, "created": True}


@pytest.mark.parametrize("told", [True, False])
async def test_the_turn_ends_without_another_call(told: bool) -> None:
    client = FakeLlmClient(models=frozenset({"agente"}))
    call = ToolCall(id=str(uuid.uuid4()), name="calendar.create_event", arguments={})
    for text, calls in (("", [call]), ("Del modelo.", [])):
        client.queue_result(
            CompletionResult(
                text=text,
                finish_reason="tool_calls" if calls else "stop",
                tool_calls=calls,
                prompt_tokens=1,
                completion_tokens=1,
                model_name="fake",
                latency_ms=1.0,
            )
        )
    registry = ToolRegistry([_Create()])
    done = await run_tool_loop(
        llm_client=client,
        model="agente",
        messages=[ChatMessage(role="user", content=_ASK)],
        specs=registry.specs_for(["calendar"]),
        registries=(registry, None),
        fallback_text="RESPALDO",
        confirm=lambda actions: _say(*actions) if told else None,  # type: ignore[arg-type]
    )
    assert done.finish_reason == "stop"
    assert len(done.actions) == 1
    assert len(client.complete_calls) == (1 if told else 2)
    assert done.text == (_say(_created()) if told else "Del modelo.")


@pytest.mark.parametrize(
    ("extra", "models", "history", "offered"),
    [
        ({}, {"agente"}, [], True),
        ({}, {"agente"}, [ChatMessage(role="assistant", content="Listo.")], True),
        # Hubo una crisis en la charla.
        ({}, {"agente"}, [ChatMessage(role="assistant", content="Llamá al 135.")], False),
        # Con un modelo propio, hace falta que el clasificador lo haya marcado común.
        ({}, {"agente", "vida"}, [], False),
        ({"sensitive": False}, {"agente", "vida"}, [], True),
        ({"instruction": "Contalo más corto."}, {"agente"}, [], False),
        ({"replaced_actions": "Ya creó un evento."}, {"agente"}, [], False),
    ],
)
async def test_when_the_router_offers_it(
    monkeypatch: pytest.MonkeyPatch,
    extra: dict[str, Any],
    models: set[str],
    history: list[ChatMessage],
    offered: bool,
) -> None:
    empty = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    loop = AsyncMock(return_value=ToolLoopResult(text="x", actions=[], finish_reason="stop"))
    monkeypatch.setattr(router, "build_memory_context", lambda **_kw: empty)
    monkeypatch.setattr(router, "run_tool_loop", loop)
    await router.route(
        ChatRequest(text=_ASK, mode=Mode.PRODUCTIVIDAD, session_id="s", **extra),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=FakeLlmClient(models=frozenset(models)),
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=load_llm_config(),
        history=history,
    )
    assert (loop.await_args.kwargs["confirm"] is not None) is offered
