"""``calendar.create_event`` no duplica: frena si ya hay un evento parecido.

Con Haiku, «Pasame la clase de inglés de mañana a las 19» creaba otra clase a las 19 en vez de
mover la que había. El store es un doble en memoria con las series de ``CalendarEventStore``.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.core.recurrence import event_starts
from app.llm.clients.fakes import FakeLlmClient
from app.llm.schemas import ChatMessage, CompletionResult, ToolCall
from app.llm.tool_loop import (
    _ACTIONS_DONE_TEXT,
    _PARTLY_DONE_TEXT,
    MAX_TOOL_CALLS_PER_TURN,
    MAX_TOOL_RUNS_PER_TURN,
    effects_ack_text,
    run_tool_loop,
)
from app.llm.tools.calendar import AgentCreateEventTool, calendar_registry
from app.llm.tools.duplicates import identical_title, similar_title
from app.schemas.calendar_event import EventCreate
from app.services.calendar import CalendarEventStore
from app.services.turn_actions import compact_actions, keeps_turn, lasting_actions

_TZ = "America/Argentina/Buenos_Aires"
# Lunes 28 de diciembre de 2026, 10:00 en Buenos Aires.
_NOW = datetime(2026, 12, 28, 13, tzinfo=UTC)


class _Store:
    """Lo que usan las tools de ``calendar`` de un ``CalendarEventStore``, en memoria."""

    def __init__(self, *events: dict[str, Any]) -> None:
        self.rows = [
            {
                "id": str(uuid.uuid4()),
                "duration_min": 60,
                "status": "confirmed",
                "all_day": False,
                "location": None,
                "recurrence": None,
                "time_zone": _TZ,
                "source": "ynara",
                "notes": "algo privado",
                "meeting_url": None,
                **event,
            }
            for event in events
        ]
        self.windows: list[tuple[datetime, datetime]] = []

    async def create_event(self, payload: EventCreate) -> dict[str, Any]:
        row = {"id": str(uuid.uuid4()), "source": "ynara", **payload.model_dump(mode="json")}
        for old in self.rows:
            same = ("title", "duration_min", "location", "all_day", "recurrence")
            if all(old[k] == row[k] for k in same) and _at(old) == _at(row):
                return {**old, "created": False}
        self.rows.append({**row, "status": "confirmed"})
        return {**self.rows[-1], "created": True}

    async def list_events(
        self, from_dt: datetime, to_dt: datetime, *, limit: int | None = None, tz: str | None = None
    ) -> tuple[list[dict[str, Any]], bool]:
        self.windows.append((from_dt, to_dt))
        found = []
        for row in self.rows:
            starts = [_at(row)]
            if row["recurrence"]:
                starts = event_starts(
                    _at(row), row["recurrence"], tz=_TZ, from_dt=from_dt, to_dt=to_dt
                )
            # Uno de día completo cuenta si se cruza con la ventana, como en el store.
            before = timedelta(minutes=row["duration_min"]) if row["all_day"] else timedelta(0)
            starts = [at for at in starts if from_dt - before < at < to_dt or at == from_dt][:14]
            if starts:
                found.append({**row, "start_at": starts[0].isoformat()})
        return found[:limit], False

    async def get_event(self, event_id: uuid.UUID) -> dict[str, Any] | None:
        return next((dict(row) for row in self.rows if row["id"] == str(event_id)), None)

    async def update_event(self, event_id: uuid.UUID, updates: dict[str, Any]) -> dict[str, Any]:
        row = next(row for row in self.rows if row["id"] == str(event_id))
        row.update({k: v.isoformat() if isinstance(v, datetime) else v for k, v in updates.items()})
        return dict(row)

    async def delete_event(self, event_id: uuid.UUID) -> bool:
        before = len(self.rows)
        self.rows = [row for row in self.rows if row["id"] != str(event_id)]
        return len(self.rows) < before

    async def has_more_events(self, from_dt: datetime, to_dt: datetime) -> bool:
        return False


def _at(row: dict[str, Any]) -> datetime:
    return datetime.fromisoformat(row["start_at"])


def _tool(store: _Store) -> AgentCreateEventTool:
    return AgentCreateEventTool(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]


async def _create(store: _Store, title: str, start_at: str, **extra: object) -> dict[str, Any]:
    result: dict[str, Any] = await _tool(store).execute(
        {"title": title, "start_at": start_at, **extra}
    )
    return result


def _class(**fields: Any) -> dict[str, Any]:
    """La clase de inglés del martes 29 a las 18."""
    return {"title": "Clase de inglés", "start_at": "2026-12-29T18:00:00-03:00", **fields}


# --- Títulos -----------------------------------------------------------------


def test_the_identical_title_ignores_accents_case_and_spaces() -> None:
    assert identical_title("Clase de inglés", " clase  de INGLES")
    for other in ("Clases de inglés", "Clase inglés", "Tomar vitamina E"):
        assert not identical_title("Clase de inglés", other)
    assert not identical_title("Tomar vitamina A", "Tomar vitamina E")


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("Clase de inglés", "clases de INGLES"),
        ("Turno con la podóloga", "Podóloga"),
        ("Turno con la podóloga", "Consulta podóloga"),
        ("Gimnasio", "El gimnasio"),
        ("Cena con Juli", "Cena Juli"),
        ("Dentista", "Dentista con Pérez"),
        ("Clase de inglés", "Clase de inglés con Ana"),
        # La genérica de uno solo no los separa.
        ("Turno con el dentista", "Dentista con Pérez"),
        ("Actividades del jardín", "Evento jardín"),
        # De más, pero es la misma forma que la del dentista.
        ("Reunión con Juli", "Cena con Juli"),
        ("Reunión", "La reunión"),
        ("Mi turno", "Turno"),
        # Se parecen, pero no son el mismo: se destraban repitiendo.
        ("Reunión con Ana", "Reunión sin Ana"),
        ("Tomar vitamina", "Tomar vitamina A"),
        # Solo genéricas: el título idéntico.
        ("Reunión", "reunion"),
        ("Turno", "Turno"),
        ("de la", "de la"),
    ],
)
def test_similar_titles(one: str, other: str) -> None:
    assert similar_title(one, other) and similar_title(other, one)


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("Clase", "Clase de inglés"),
        ("Reunión", "Reunión con Lucía"),
        ("Turno con la podóloga", "Turno con la kinesióloga"),
        ("Clase de inglés", "Clase de piano"),
        ("Reunión con Lucía", "Reunión con Martín"),
        ("Reunión con Martín", "Llamada con Martín"),
        ("Parcial 1", "Parcial 2"),
        ("Cumple de Sofi", "Cena con Sofi"),
        ("", "Gimnasio"),
        ("Tomar vitamina A", "Tomar vitamina E"),
        ("Vitamina A a la mañana", "Vitamina E a la mañana"),
        ("Grupo A", "Grupo E"),
        ("Clase de C++", "Clase de C#"),
        ("Clase de C", "Clase de C++"),
    ],
)
def test_titles_that_do_not_match(one: str, other: str) -> None:
    assert not similar_title(one, other) and not similar_title(other, one)


# --- Freno -------------------------------------------------------------------


async def test_a_similar_event_stops_the_create_and_says_which() -> None:
    store = _Store(_class(), {"title": "Dentista", "start_at": "2026-12-30T11:00:00-03:00"})
    result = await _create(store, "Clase de ingles", "2026-12-29T19:00:00-03:00")
    assert result["status"] == "confirmation_required"
    assert result["action"] == "calendar.create_event"
    assert result["created"] is False
    assert [event["id"] for event in result["events"]] == [store.rows[0]["id"]]
    assert "calendar.update_event" in result["detail"]
    assert "repetí la misma llamada" in result["detail"]
    assert "Google" not in result["detail"]
    # Las notas no salen al proveedor del modelo.
    assert "privado" not in json.dumps(result)
    assert len(store.rows) == 2


async def test_the_same_call_again_creates_it_once_the_stop_was_seen() -> None:
    store = _Store(_class())
    tool = _tool(store)
    args = {"title": "Clase de inglés", "start_at": "2026-12-31T19:00:00-03:00"}
    # Dos iguales de la misma tanda: el modelo todavía no vio la respuesta.
    for _ in range(2):
        assert (await tool.execute(args))["status"] == "confirmation_required"
    assert len(store.rows) == 1
    tool.turn.start_round()
    result = await tool.execute(args)
    assert result["created"] is True
    assert "note" not in result
    # Y una más es la que se acaba de crear, no una que ya estaba.
    again = await tool.execute(args)
    assert (again["id"], again["created"]) == (result["id"], False)
    assert "acabás de crear" in again["note"] and "ya estaba" not in again["note"]
    assert len(store.rows) == 2


async def test_without_a_similar_one_it_is_created_at_once() -> None:
    store = _Store(_class())
    result = await _create(store, "Turno con la podóloga", "2026-12-29T11:00:00-03:00")
    assert result["created"] is True
    assert len(store.windows) == 1


async def test_the_same_event_at_the_same_time_is_that_one() -> None:
    store = _Store(_class())
    for extra in ({}, {"duration_min": 60}):
        result = await _create(store, "clase de ingles", "2026-12-29T21:00:00+00:00", **extra)
        assert (result["id"], result["created"]) == (store.rows[0]["id"], False)
        assert "No se creó nada" in result["note"]
        assert "status" in result and result["status"] != "confirmation_required"
    assert len(store.rows) == 1


async def test_the_exact_same_event_says_it_was_already_there_too() -> None:
    store = _Store({"title": "Reunión", "start_at": "2026-12-29T18:00:00-03:00"})
    result = await _create(store, "Reunión", "2026-12-29T18:00:00-03:00")
    assert (result["id"], result["created"]) == (store.rows[0]["id"], False)
    assert "No se creó nada" in result["note"]
    # A otra hora frena, aunque el título sea solo una palabra genérica.
    other = await _create(store, "Reunión", "2026-12-29T19:00:00-03:00")
    assert other["status"] == "confirmation_required"


@pytest.mark.parametrize(
    ("saved", "title"),
    [("Vitamina A", "Vitamina E"), ("Clase de C++", "Clase de C#"), ("Parcial 1", "Parcial 2")],
)
async def test_another_thing_at_the_same_time_is_created(saved: str, title: str) -> None:
    store = _Store({"title": saved, "start_at": "2026-12-29T18:00:00-03:00"})
    assert (await _create(store, title, "2026-12-29T18:00:00-03:00"))["created"] is True


async def test_the_store_also_compares_the_place_and_the_whole_day() -> None:
    # Sin base: la consulta con que busca el mismo evento. En la base, ``test_calendar_store``.
    session = MagicMock(execute=AsyncMock(return_value=MagicMock()))
    await CalendarEventStore(session, uuid.uuid4())._find_duplicate(
        title="Feria",
        start_at=_NOW,
        duration_min=60,
        recurrence=None,
        location="Palermo",
        all_day=False,
    )
    where = str(session.execute.call_args_list[0].args[0]).split("WHERE")[1]
    assert "location IS NOT DISTINCT FROM" in where
    assert "all_day IS false" in where


async def test_a_similar_one_at_the_same_time_can_still_be_created() -> None:
    store = _Store({"title": "Cena con Ana", "start_at": "2026-12-29T21:00:00-03:00"})
    tool = _tool(store)
    args = {"title": "Cena sin Ana", "start_at": "2026-12-29T21:00:00-03:00"}
    assert (await tool.execute(args))["status"] == "confirmation_required"
    tool.turn.start_round()
    assert (await tool.execute(args))["created"] is True


@pytest.mark.parametrize(
    "extra",
    [
        {"duration_min": 90},
        {"location": "Palermo"},
        {"recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"], "time_zone": _TZ},
        {"all_day": True},
    ],
)
async def test_the_same_time_with_something_else_different_stops(extra: dict[str, object]) -> None:
    store = _Store(_class())
    result = await _create(store, "Clase de inglés", "2026-12-29T18:00:00-03:00", **extra)
    assert result["status"] == "confirmation_required"
    assert len(store.rows) == 1


async def test_a_series_counts_with_any_of_its_dates() -> None:
    series = _class(
        title="Gimnasio",
        start_at="2026-10-05T08:00:00-03:00",
        recurrence=["RRULE:FREQ=DAILY"],
    )
    # El día 20 no entra en las fechas que trae la lista: se busca esa hora aparte.
    for day in ("2026-12-29", "2027-01-20"):
        store = _Store(series)
        same = await _create(store, "Gimnasio", f"{day}T08:00:00-03:00")
        assert (same["id"], same["created"]) == (store.rows[0]["id"], False)
        assert _at(same) == datetime.fromisoformat(f"{day}T08:00:00-03:00")
        other = await _create(store, "Gimnasio", f"{day}T19:00:00-03:00")
        assert other["status"] == "confirmation_required"
        assert other["events"][0]["recurrence"] == ["RRULE:FREQ=DAILY"]


async def test_the_same_series_again_is_that_one() -> None:
    rule = {"recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"], "time_zone": _TZ}
    store = _Store(_class(**rule))
    result = await _create(store, "Clase de inglés", "2026-12-29T18:00:00-03:00", **rule)
    assert (result["id"], result["created"]) == (store.rows[0]["id"], False)


async def test_a_whole_day_event_is_the_same_on_the_same_day() -> None:
    store = _Store(
        {
            "title": "Cumple de Sofi",
            "start_at": "2027-01-02T00:00:00-03:00",
            "all_day": True,
            "duration_min": 1440,
        }
    )
    same = await _create(store, "Cumple de Sofi", "2027-01-02T09:00:00-03:00", all_day=True)
    assert (same["id"], same["created"]) == (store.rows[0]["id"], False)
    other = await _create(store, "Cumple de Sofi", "2027-01-03", all_day=True)
    assert other["status"] == "confirmation_required"


async def test_a_whole_day_event_uses_the_day_of_its_own_time_zone() -> None:
    # Guardado en Madrid: su día 2 empieza el 1 a las 20 en Buenos Aires.
    store = _Store(
        {
            "title": "Cumple de Sofi",
            "start_at": "2027-01-01T23:00:00+00:00",
            "time_zone": "Europe/Madrid",
            "all_day": True,
            "duration_min": 1440,
        }
    )
    same = await _create(store, "Cumple de Sofi", "2027-01-02", all_day=True)
    assert (same["id"], same["created"]) == (store.rows[0]["id"], False)
    other = await _create(store, "Cumple de Sofi", "2027-01-01", all_day=True)
    assert other["status"] == "confirmation_required"


async def test_asking_for_a_series_says_a_single_event_does_not_become_one() -> None:
    rule = {"recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"], "time_zone": _TZ}
    store = _Store(_class())
    stopped = await _create(store, "Clase de inglés", "2026-12-29T18:00:00-03:00", **rule)
    assert "no se convierte en uno que se repite" in stopped["detail"]
    assert "calendar.delete_event" in stopped["detail"]
    single = await _create(store, "Clase de inglés", "2026-12-29T19:00:00-03:00")
    assert "no se convierte" not in single["detail"]


async def test_a_google_event_stops_and_says_it_cannot_be_moved_here() -> None:
    store = _Store(_class(source="google"))
    result = await _create(store, "Clase de inglés", "2026-12-29T19:00:00-03:00")
    assert result["events"][0]["source"] == "google"
    assert "Google Calendar" in result["detail"]


async def test_cancelled_and_past_events_do_not_stop_it() -> None:
    store = _Store(_class(status="cancelled"), _class(start_at="2026-12-22T18:00:00-03:00"))
    result = await _create(store, "Clase de inglés", "2026-12-29T19:00:00-03:00")
    assert result["created"] is True


async def test_one_that_already_ended_today_still_counts() -> None:
    # «No llegué al gimnasio de las 8, pasámelo a las 19», a las 10.
    store = _Store({"title": "Gimnasio", "start_at": "2026-12-28T08:00:00-03:00"})
    result = await _create(store, "Gimnasio", "2026-12-28T19:00:00-03:00")
    assert result["status"] == "confirmation_required"


@pytest.mark.parametrize(
    ("start_at", "from_dt", "to_dt"),
    [
        ("2026-12-29T19:00:00", "2026-12-28", "2027-01-29"),
        ("2027-03-10T19:00:00", "2026-12-28", "2027-04-10"),
        ("2026-12-26T19:00:00", "2026-12-26", "2027-01-28"),
        # Tarde a la noche en Buenos Aires ya es el día siguiente en UTC.
        ("2026-12-26T23:30:00", "2026-12-26", "2027-01-28"),
    ],
)
async def test_the_window_goes_from_today_to_a_month_after(
    start_at: str, from_dt: str, to_dt: str
) -> None:
    store = _Store()
    await _create(store, "Dentista", start_at)
    offset = timedelta(hours=3)
    assert store.windows == [
        (
            datetime.fromisoformat(from_dt).replace(tzinfo=UTC) + offset,
            datetime.fromisoformat(to_dt).replace(tzinfo=UTC) + offset,
        )
    ]


@pytest.mark.parametrize("start_at", ["9999-12-31T19:00:00-03:00", "0001-01-01T00:00:00+14:00"])
async def test_a_date_at_the_edge_of_the_calendar_does_not_break(start_at: str) -> None:
    store = _Store(_class())
    assert (await _create(store, "Dentista", start_at))["created"] is True


async def test_several_new_dates_in_one_turn_do_not_stop_each_other() -> None:
    store = _Store()
    tool = _tool(store)
    for day in (28, 30):
        result = await tool.execute(
            {"title": "Gimnasio", "start_at": f"2026-12-{day}T20:00:00-03:00"}
        )
        assert result["created"] is True
    # El turno siguiente arma otra tool: ahí sí cuentan.
    later = await _create(store, "Gimnasio", "2026-12-31T20:00:00-03:00")
    assert len(later["events"]) == 2


async def test_the_registry_passes_the_clock() -> None:
    store = _Store()
    registry = calendar_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    await registry.execute(
        "calendar.create_event", {"title": "Dentista", "start_at": "2026-12-29T10:00:00"}
    )
    assert store.windows[0][0] == datetime(2026, 12, 28, 3, tzinfo=UTC)


# --- Elegir cuál -------------------------------------------------------------


def _two_classes() -> _Store:
    return _Store(
        _class(), _class(title="Clase de inglés con Ana", start_at="2026-12-30T10:00:00-03:00")
    )


@pytest.mark.parametrize("name", ["update_event", "delete_event"])
async def test_choosing_between_two_similar_events_shows_both_first(name: str) -> None:
    store = _two_classes()
    registry = calendar_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    chosen = store.rows[0]["id"]
    extra = {"start_at": "2026-12-29T19:00:00"} if name == "update_event" else {"confirmed": True}
    call = (f"calendar.{name}", {"event_id": chosen, **extra})
    before = [dict(row) for row in store.rows]
    stopped = await registry.execute(*call)
    assert stopped["status"] == "confirmation_required"
    rows = stopped["events"]
    assert isinstance(rows, list)
    assert [row["id"] for row in rows] == [row["id"] for row in store.rows]
    assert all("start_at" in row and "recurrence" in row for row in rows)
    assert "privado" not in json.dumps(stopped)
    assert store.rows == before
    # En la misma tanda sigue frenado; vista la respuesta, la misma llamada lo hace.
    assert (await registry.execute(*call))["status"] == "confirmation_required"
    registry.start_round()
    done = await registry.execute(*call)
    assert done.get("changed") is True or "deleted" in done


async def test_a_series_and_past_events_do_not_make_it_choose() -> None:
    store = _Store(
        _class(recurrence=["RRULE:FREQ=WEEKLY;BYDAY=TU"]),
        {"title": "Dentista", "start_at": "2026-12-30T11:00:00-03:00"},
        {"title": "Dentista", "start_at": "2026-12-28T08:00:00-03:00"},
        {"title": "Dentista", "start_at": "2026-12-31T08:00:00-03:00", "status": "cancelled"},
    )
    registry = calendar_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    # Las fechas de una serie son un solo evento: solo le falta el paso de «todas».
    series = await registry.execute(
        "calendar.update_event", {"event_id": store.rows[0]["id"], "title": "Inglés"}
    )
    assert "target" in series and "events" not in series
    moved = await registry.execute(
        "calendar.update_event",
        {"event_id": store.rows[1]["id"], "start_at": "2026-12-30T12:00:00"},
    )
    assert moved["changed"] is True


async def test_what_this_turn_created_can_be_changed_at_once() -> None:
    store = _Store()
    registry = calendar_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    made = [
        await registry.execute(
            "calendar.create_event",
            {"title": "Gimnasio", "start_at": f"2026-12-{day}T20:00:00-03:00"},
        )
        for day in (28, 30)
    ]
    moved = await registry.execute(
        "calendar.update_event", {"event_id": made[0]["id"], "start_at": "2026-12-28T21:00:00"}
    )
    assert moved["changed"] is True


# --- Turno entero ------------------------------------------------------------


def _completion(text: str = "", *calls: ToolCall) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="tool_calls" if calls else "stop",
        tool_calls=list(calls),
        prompt_tokens=1,
        completion_tokens=1,
        model_name="fake",
        latency_ms=1.0,
    )


def _call(name: str, **arguments: object) -> ToolCall:
    return ToolCall(id=str(uuid.uuid4()), name=f"calendar.{name}", arguments=arguments)


async def _turn(store: _Store, *results: CompletionResult) -> tuple[str, list[dict[str, object]]]:
    client = FakeLlmClient(models=frozenset({"agente"}))
    for result in results:
        client.queue_result(result)
    registry = calendar_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    done = await run_tool_loop(
        llm_client=client,
        model="agente",
        messages=[ChatMessage(role="user", content="Pasame la clase de inglés a las 19")],
        specs=registry.specs_for(["calendar"]),
        registries=(registry, None),
        fallback_text="RESPALDO",
    )
    return done.text, done.actions


_AT_19 = {"title": "Clase de inglés", "start_at": "2026-12-29T19:00:00-03:00"}


async def test_a_stopped_create_is_not_an_action_done() -> None:
    window = {"from_dt": "2026-12-28T00:00:00-03:00", "to_dt": "2026-12-31T00:00:00-03:00"}
    for calls in (
        [_call("create_event", **_AT_19)],
        [_call("create_event", **_AT_19), _call("create_event", **_AT_19)],
    ):
        text, actions = await _turn(
            _Store(_class()), _completion("", *calls), _completion(), _completion()
        )
        # Ni el acuse «Listo, hecho.» ni un efecto en el registro del turno.
        assert text == "RESPALDO"
        records = compact_actions(actions)
        assert records is not None
        assert {(r.status, r.effect) for r in records} == {("confirmation_required", None)}
        assert lasting_actions(records) == []
        assert not keeps_turn(records)

    listed, _ = await _turn(
        _Store(_class()),
        _completion("", _call("list_events", **window)),
        _completion("", _call("create_event", **_AT_19)),
        _completion(),
        _completion(),
    )
    assert listed == "RESPALDO"


async def test_moving_it_after_the_stop_is_the_only_thing_done() -> None:
    store = _Store(_class())
    move = _call("update_event", event_id=store.rows[0]["id"], start_at=_AT_19["start_at"])
    text, actions = await _turn(
        store,
        _completion("", _call("create_event", **_AT_19)),
        _completion("", move),
        _completion(),
        _completion(),
    )
    assert text == _ACTIONS_DONE_TEXT
    records = compact_actions(actions)
    assert records is not None
    assert [r.effect for r in lasting_actions(records)] == ["changed"]
    assert len(store.rows) == 1
    assert _at(store.rows[0]) == datetime(2026, 12, 29, 22, tzinfo=UTC)


def _gym(day: int) -> ToolCall:
    return _call("create_event", title="Gimnasio", start_at=f"2027-01-{day:02}T19:00:00-03:00")


async def test_five_similar_dates_in_one_request_create_five() -> None:
    store = _Store({"title": "Gimnasio", "start_at": "2027-01-02T08:00:00-03:00"})
    days = [4, 5, 6, 7, 8]
    text, actions = await _turn(
        store,
        _completion("", *map(_gym, days)),
        _completion("", *map(_gym, days)),
        _completion("Listo, agendé los cinco."),
    )
    assert text == "Listo, agendé los cinco."
    assert len(actions) == 2 * len(days) > MAX_TOOL_CALLS_PER_TURN
    assert len(store.rows) == 1 + len(days)


async def test_repeating_stops_has_a_hard_limit() -> None:
    store = _Store(
        *({"title": f"Curso {n}", "start_at": "2027-01-02T08:00:00-03:00"} for n in range(40))
    )
    calls = [
        _call("create_event", title=f"Curso {n}", start_at="2027-01-05T19:00:00-03:00")
        for n in range(40)
    ]
    text, actions = await _turn(store, _completion("", *calls), _completion("No creé ninguno."))
    assert text == "No creé ninguno."
    assert len(actions) == MAX_TOOL_RUNS_PER_TURN
    assert len(store.rows) == 40


async def test_an_unsolved_stop_is_not_closed_as_done() -> None:
    dentist = _call("create_event", title="Dentista", start_at="2026-12-31T10:00:00-03:00")
    text, actions = await _turn(
        _Store(_class()),
        _completion("", dentist, _call("create_event", **_AT_19)),
        _completion(),
        _completion(),
    )
    assert text == _PARTLY_DONE_TEXT == effects_ack_text("stop", actions)
    # Repetida, ya no queda nada pendiente.
    text, actions = await _turn(
        _Store(_class()),
        _completion("", dentist, _call("create_event", **_AT_19)),
        _completion("", _call("create_event", **_AT_19)),
        _completion(),
        _completion(),
    )
    assert text == _ACTIONS_DONE_TEXT == effects_ack_text("stop", actions)


async def test_one_create_does_not_solve_two_stops() -> None:
    store = _Store({"title": "Gimnasio", "start_at": "2027-01-02T08:00:00-03:00"})
    text, _ = await _turn(
        store,
        _completion("", _gym(4), _gym(5)),
        _completion("", _gym(4)),
        _completion(),
        _completion(),
    )
    assert text == _PARTLY_DONE_TEXT


async def test_a_delete_stopped_twice_and_then_done_is_done() -> None:
    store = _two_classes()
    chosen = store.rows[0]["id"]
    text, _ = await _turn(
        store,
        _completion("", _call("delete_event", event_id=chosen)),
        _completion("", _call("delete_event", event_id=chosen)),
        _completion("", _call("delete_event", event_id=chosen, confirmed=True)),
        _completion(),
        _completion(),
    )
    assert text == _ACTIONS_DONE_TEXT
    assert len(store.rows) == 1


def test_a_stop_repeated_with_confirmed_counts_once() -> None:
    """Pidió borrar una fecha, lo frenaron dos veces y borró la que mostró el segundo freno."""
    stopped = {"status": "confirmation_required", "similar": [{"id": "serie"}]}
    actions = [
        {"name": "calendar.delete_event", "arguments": arguments, "result": result}
        for arguments, result in (
            ({"event_id": "fecha"}, {"status": "confirmation_required"}),
            ({"event_id": "fecha", "confirmed": True}, stopped),
            ({"event_id": "serie", "confirmed": True}, {"deleted": {"id": "serie"}}),
        )
    ]
    assert effects_ack_text("stop", actions) == _ACTIONS_DONE_TEXT


async def test_creating_something_else_does_not_solve_a_stop() -> None:
    dentist = _call("create_event", title="Dentista", start_at="2026-12-31T10:00:00-03:00")
    text, _ = await _turn(
        _Store(_class()),
        _completion("", _call("create_event", **_AT_19)),
        _completion("", dentist),
        _completion(),
        _completion(),
    )
    assert text == _PARTLY_DONE_TEXT


@pytest.mark.parametrize("deleted", [1, 2])
async def test_deleting_one_of_two_similar_events_leaves_the_other_pending(deleted: int) -> None:
    store = _two_classes()
    calls = [_call("delete_event", event_id=row["id"], confirmed=True) for row in store.rows]
    text, _ = await _turn(
        store,
        _completion("", *calls),
        # En el orden inverso: cada borrado resuelve su freno, no el primero que lo nombra.
        _completion("", *calls[::-1][:deleted]),
        _completion(),
        _completion(),
    )
    assert text == (_PARTLY_DONE_TEXT if deleted == 1 else _ACTIONS_DONE_TEXT)
    assert len(store.rows) == 2 - deleted
