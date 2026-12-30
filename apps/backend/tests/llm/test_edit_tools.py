"""Tests de las tools que editan, borran y completan desde el chat.

``calendar.update_event`` / ``calendar.delete_event`` / ``task.complete_task`` /
``task.delete_task`` / ``reminder.update`` / ``reminder.cancel``. Capa fina sobre los stores de
``app/services/``: reciben el id que el modelo leyó de ``list_*``.

UNIT (sin DB): stores de mentira en memoria; cubren args, huso y errores.
INTEGRATION (``@pytest.mark.integration``, DB de tests real): los stores reales con dos
usuarios; un id ajeno da ``not_found`` y la fila del otro queda intacta.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import EventStatus, ReminderStatus, TaskStatus
from app.llm.tools.calendar import (
    AgentDeleteEventTool,
    AgentUpdateEventTool,
    _series_id,
    calendar_registry,
)
from app.llm.tools.reminder import (
    AgentCancelReminderTool,
    AgentUpdateReminderTool,
    reminder_registry,
)
from app.llm.tools.task import AgentCompleteTaskTool, AgentDeleteTaskTool, task_registry
from app.models.calendar_event import CalendarEvent
from app.models.reminder import Reminder
from app.models.task import Task
from app.models.user import User
from app.services.calendar import CalendarEventStore
from app.services.reminders import ReminderStore
from app.services.tasks import TaskStore
from app.services.turn_actions import compact_actions

_AR = "America/Argentina/Buenos_Aires"
_ID = "6f1c2b9e-4b7a-4c1e-9a55-0d6f3c2a1b10"


# Con el id del evento, cambiar o borrar una serie pide confirmación y devuelve uno de estos.
_SERIES_ID = str(_series_id(UUID(_ID), deleting=False))
_DELETE_ID = str(_series_id(UUID(_ID), deleting=True))


def _code(result: dict[str, object]) -> str:
    return result["error"]["code"]  # type: ignore[index,no-any-return]


# ---------------------------------------------------------------------------
# Stores de mentira (misma interfaz que los reales, sin Postgres)
# ---------------------------------------------------------------------------


class FakeEventStore:
    def __init__(self, rows: dict[str, dict[str, object]] | None = None) -> None:
        self.rows = rows or {}
        self.updates: list[dict[str, object]] = []

    async def get_event(self, event_id: UUID) -> dict[str, object] | None:
        return self.rows.get(str(event_id))

    async def update_event(
        self, event_id: UUID, updates: dict[str, object]
    ) -> dict[str, object] | None:
        row = self.rows.get(str(event_id))
        if row is None:
            return None
        self.updates.append(updates)
        return {**row, **updates}

    async def delete_event(self, event_id: UUID) -> bool:
        return self.rows.pop(str(event_id), None) is not None

    async def list_events(self, *_window: object, **_options: object) -> tuple[list[object], bool]:
        # Sin otros eventos parecidos: elegir cuál se prueba en ``test_similar_events.py``.
        return [], False


class FakeTaskStore:
    def __init__(self, statuses: dict[str, str] | None = None) -> None:
        self.statuses = statuses or {}
        self.calls: list[tuple[UUID, TaskStatus]] = []

    def _row(self, task_id: UUID) -> dict[str, object]:
        return {"id": str(task_id), "title": "Pagar la luz", "status": self.statuses[str(task_id)]}

    async def get_task(self, task_id: UUID) -> dict[str, object] | None:
        return self._row(task_id) if str(task_id) in self.statuses else None

    async def set_status(self, task_id: UUID, status: TaskStatus) -> dict[str, object] | None:
        self.calls.append((task_id, status))
        if str(task_id) not in self.statuses:
            return None
        self.statuses[str(task_id)] = status.value
        return self._row(task_id)

    async def delete_task(self, task_id: UUID) -> bool:
        return self.statuses.pop(str(task_id), None) is not None


class FakeReminderStore:
    def __init__(self, rows: dict[str, dict[str, object]] | None = None) -> None:
        self.rows = rows or {}
        self.updates: list[dict[str, object]] = []

    async def get_reminder(self, reminder_id: UUID) -> dict[str, object] | None:
        return self.rows.get(str(reminder_id))

    async def update_reminder(
        self, reminder_id: UUID, updates: dict[str, object]
    ) -> dict[str, object] | None:
        row = self.rows.get(str(reminder_id))
        if row is None:
            return None
        self.updates.append(updates)
        return {**row, **updates}

    async def delete_reminder(self, reminder_id: UUID) -> bool:
        return self.rows.pop(str(reminder_id), None) is not None

    async def list_all(self, **_options: object) -> list[object]:
        # Sin otros parecidos: elegir cuál se prueba en ``test_similar_reminders.py``.
        return []


def _event(**fields: Any) -> dict[str, object]:
    start_at = "2026-06-12T13:00:00Z"
    return {"id": _ID, "title": "Dentista", "start_at": start_at, "time_zone": None, **fields}


def _series(**fields: Any) -> dict[str, object]:
    """Martes a las 18 en Buenos Aires, desde el 3 de noviembre de 2026."""
    return _event(
        title="Clase de inglés",
        start_at="2026-11-03T21:00:00Z",
        **{"time_zone": _AR, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"], **fields},
    )


# ---------------------------------------------------------------------------
# calendar.update_event / calendar.delete_event sobre una serie
# ---------------------------------------------------------------------------


class TestEventSeries:
    async def test_update_asks_before_touching_every_date(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "start_at": "2026-12-29T19:00:00"})

        assert result["status"] == "confirmation_required"
        assert "No se cambió nada" in str(result["detail"])
        # La fecha en que empezó la serie no viaja: el modelo la contaba como la próxima.
        assert "start_at" not in result["target"]  # type: ignore[operator]
        assert store.updates == []

    @pytest.mark.parametrize(
        "args",
        [{"event_id": _ID}, {"event_id": _ID, "confirmed": True}, {"event_id": _DELETE_ID}],
    )
    async def test_delete_asks_before_deleting_every_date(self, args: dict[str, object]) -> None:
        # «Borrá la clase de mañana» llega con confirmed=true: no puede borrar la serie.
        store = FakeEventStore({_ID: _series()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(args)

        assert result["status"] == "confirmation_required"
        assert result["target"]["id"] == _DELETE_ID  # type: ignore[index]
        assert "No se borró nada" in str(result["detail"])
        assert _ID in store.rows

    async def test_deletes_the_whole_series_when_confirmed(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _DELETE_ID, "confirmed": True})

        assert result["deleted"]["title"] == "Clase de inglés"  # type: ignore[index]
        assert "start_at" not in result["deleted"]  # type: ignore[operator]
        assert store.rows == {}

    async def test_the_series_id_only_works_on_a_series(self) -> None:
        store = FakeEventStore({_ID: _event()})

        change = AgentUpdateEventTool(store)  # type: ignore[arg-type]
        delete = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        assert _code(await change.execute({"event_id": _SERIES_ID, "title": "X"})) == "not_found"
        assert _code(await delete.execute({"event_id": _DELETE_ID, "confirmed": True})) == (
            "not_found"
        )
        assert _ID in store.rows

    async def test_the_id_to_change_a_series_does_not_delete_it(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "confirmed": True})

        assert _code(result) == "not_found"
        assert _ID in store.rows

    async def test_does_not_ask_about_a_change_it_cannot_make(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "start_at": "2026-12-30T18:00:00"})

        assert _code(result) == "series_not_movable"

    async def test_the_same_time_with_a_new_title_is_accepted(self) -> None:
        lines = ["RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE:20270105T210000Z"]
        store = FakeEventStore({_ID: _series(recurrence=lines)})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute(
            {"event_id": _SERIES_ID, "start_at": "2026-12-29T18:00:00", "title": "Inglés"}
        )

        assert result["title"] == "Inglés"
        assert store.updates[0]["start_at"] == datetime(2026, 11, 3, 21, 0, tzinfo=UTC)

    async def test_the_answer_carries_the_series_id_to_the_next_turn(self) -> None:
        # El historial guarda solo el registro del turno: ahí tiene que estar el id.
        store = FakeEventStore({_ID: _series()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]
        args = {"event_id": _ID, "confirmed": True}

        result = await tool.execute(args)
        actions = compact_actions([{"name": tool.name, "arguments": args, "result": result}])

        assert actions is not None
        assert actions[0].id == _DELETE_ID

    async def test_new_time_keeps_the_day_the_series_started(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "start_at": "2026-12-29T19:00:00"})

        # Con el 29 de diciembre como comienzo se perdían las clases de noviembre.
        assert store.updates == [{"start_at": datetime(2026, 11, 3, 22, 0, tzinfo=UTC)}]
        assert result["start_at"] == "2026-12-29T19:00:00-03:00"
        assert result["changed"] is True

    @pytest.mark.parametrize(
        ("recurrence", "start_at", "says"),
        [
            # Miércoles: el día lo fija la regla.
            (["RRULE:FREQ=WEEKLY;BYDAY=TU"], "2026-12-30T18:00:00", "no el día"),
            # Volvería la clase salteada.
            (
                ["RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE:20280104T210000Z"],
                "2026-12-22T19:00:00",
                "las movidas quedan aparte",
            ),
            # A las 19 la última clase queda después del final.
            (
                ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20281226T210000Z"],
                "2026-12-22T19:00:00",
                "las movidas quedan aparte",
            ),
            (
                ["RRULE:FREQ=WEEKLY;BYDAY=TU;BYHOUR=18"],
                "2026-12-22T19:00:00",
                "las movidas quedan aparte",
            ),
        ],
    )
    async def test_rejects_a_change_that_would_alter_the_dates(
        self, recurrence: list[str], start_at: str, says: str
    ) -> None:
        store = FakeEventStore({_ID: _series(recurrence=recurrence)})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "start_at": start_at})

        assert _code(result) == "series_not_movable"
        assert says in str(result["error"])
        assert store.updates == []

    @pytest.mark.parametrize(
        "extra", ["UNTIL=20281231T235959Z", "UNTIL=20281226", "COUNT=200", "INTERVAL=1"]
    )
    async def test_accepts_a_change_that_keeps_every_date(self, extra: str) -> None:
        rule = f"RRULE:FREQ=WEEKLY;BYDAY=TU;{extra}"
        store = FakeEventStore({_ID: _series(recurrence=[rule, "EXDATE:20261229"])})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "start_at": "2026-12-22T19:00:00"})

        assert "error" not in result
        assert store.updates == [{"start_at": datetime(2026, 11, 3, 22, 0, tzinfo=UTC)}]

    async def test_rejects_another_time_zone(self) -> None:
        # El mismo instante es otro día en Madrid: la regla del martes caería en lunes.
        store = FakeEventStore({_ID: _series()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "time_zone": "Europe/Madrid"})

        assert _code(result) == "series_not_movable"
        assert store.updates == []

    async def test_new_title_does_not_report_the_first_date(self) -> None:
        store = FakeEventStore({_ID: _series()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _SERIES_ID, "title": "Inglés"})

        assert store.updates == [{"title": "Inglés"}]
        assert result["changed"] is True
        assert "start_at" not in result


# ---------------------------------------------------------------------------
# calendar.update_event
# ---------------------------------------------------------------------------


class TestUpdateEvent:
    async def test_moves_the_event_through_the_store(self) -> None:
        store = FakeEventStore({_ID: _event()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute(
            {"event_id": _ID, "start_at": "2026-12-10T15:00:00-03:00", "title": "Dentista 2"}
        )

        assert "error" not in result
        assert result["title"] == "Dentista 2"
        assert result["changed"] is True
        assert store.updates == [
            {"title": "Dentista 2", "start_at": datetime(2026, 12, 10, 18, 0, tzinfo=UTC)}
        ]

    async def test_same_values_report_no_change(self) -> None:
        store = FakeEventStore({_ID: _event()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "title": "Dentista"})

        assert result["changed"] is False

    async def test_naive_start_takes_the_user_zone(self) -> None:
        store = FakeEventStore({_ID: _event()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        await tool.execute({"event_id": _ID, "start_at": "2026-12-10T10:00:00"})

        assert store.updates[0]["start_at"] == datetime(2026, 12, 10, 13, 0, tzinfo=UTC)

    async def test_naive_start_takes_the_saved_event_zone(self) -> None:
        # Un evento «hora de Madrid» se mueve en hora de Madrid, no del usuario.
        store = FakeEventStore({_ID: _event(time_zone="Europe/Madrid")})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        await tool.execute({"event_id": _ID, "start_at": "2026-12-10T10:00:00"})

        assert store.updates[0]["start_at"] == datetime(2026, 12, 10, 9, 0, tzinfo=UTC)

    async def test_naive_start_takes_the_new_zone_over_the_saved_one(self) -> None:
        store = FakeEventStore({_ID: _event(time_zone="Europe/Madrid")})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        await tool.execute(
            {"event_id": _ID, "start_at": "2026-12-10T10:00:00", "time_zone": "America/New_York"}
        )

        assert store.updates[0]["start_at"] == datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
        assert store.updates[0]["time_zone"] == "America/New_York"

    async def test_unknown_id_is_not_found(self) -> None:
        store = FakeEventStore()
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "title": "x"})

        assert _code(result) == "not_found"
        assert not store.updates

    @pytest.mark.parametrize(
        "args",
        [
            {"event_id": _ID},  # nada que cambiar
            {"event_id": "no-es-un-uuid", "title": "x"},
            {"title": "x"},
            {"event_id": _ID, "title": ""},
            {"event_id": _ID, "duration_min": 0},
            {"event_id": _ID, "start_at": 1765370000},
            {"event_id": _ID, "time_zone": "UTC+3"},
            {"event_id": _ID, "title": "x", "user_id": str(uuid4())},
        ],
    )
    async def test_bad_args_are_invalid_arguments(self, args: dict[str, object]) -> None:
        store = FakeEventStore({_ID: _event()})
        tool = AgentUpdateEventTool(store, tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute(args)

        assert _code(result) == "invalid_arguments"
        assert not store.updates

    async def test_error_does_not_echo_the_value(self) -> None:
        tool = AgentUpdateEventTool(FakeEventStore(), tz=_AR)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "time_zone": "Secreto/Personal"})

        assert "Secreto" not in str(result)


# ---------------------------------------------------------------------------
# calendar.delete_event
# ---------------------------------------------------------------------------


class TestDeleteEvent:
    async def test_without_confirmation_asks_and_deletes_nothing(self) -> None:
        # Mismo patrón que memory.delete: sin confirmed=true no se borra.
        store = FakeEventStore({_ID: _event()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID})

        assert result["status"] == "confirmation_required"
        assert result["action"] == "calendar.delete_event"
        assert result["target"] == _event()
        assert _ID in store.rows

    async def test_confirmed_deletes_and_returns_what_it_deleted(self) -> None:
        store = FakeEventStore({_ID: _event()})
        tool = AgentDeleteEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "confirmed": True})

        assert result == {"deleted": _event()}
        assert store.rows == {}

    @pytest.mark.parametrize("confirmed", [False, True])
    async def test_unknown_id_is_not_found(self, confirmed: bool) -> None:
        tool = AgentDeleteEventTool(FakeEventStore())  # type: ignore[arg-type]

        result = await tool.execute({"event_id": _ID, "confirmed": confirmed})

        assert _code(result) == "not_found"

    async def test_bad_id_is_invalid_arguments(self) -> None:
        tool = AgentDeleteEventTool(FakeEventStore())  # type: ignore[arg-type]

        assert _code(await tool.execute({"event_id": "7"})) == "invalid_arguments"


# ---------------------------------------------------------------------------
# task.complete_task
# ---------------------------------------------------------------------------


class TestCompleteTask:
    @pytest.mark.parametrize(("before", "status"), [("pending", "done"), ("done", "pending")])
    async def test_sets_the_status_it_was_given(self, before: str, status: str) -> None:
        store = FakeTaskStore({_ID: before})
        tool = AgentCompleteTaskTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"task_id": _ID, "status": status})

        assert result["status"] == status
        assert result["changed"] is True
        assert store.calls == [(UUID(_ID), TaskStatus(status))]

    async def test_already_done_reports_no_change(self) -> None:
        # Tachar una tarea ya hecha no la reabre ni dice que cambió.
        tool = AgentCompleteTaskTool(FakeTaskStore({_ID: "done"}))  # type: ignore[arg-type]

        result = await tool.execute({"task_id": _ID, "status": "done"})

        assert result["status"] == "done"
        assert result["changed"] is False

    async def test_status_is_required(self) -> None:
        # Sin estado explícito no hay toggle: el modelo no puede invertirla sin querer.
        store = FakeTaskStore({_ID: "pending"})
        tool = AgentCompleteTaskTool(store)  # type: ignore[arg-type]

        assert _code(await tool.execute({"task_id": _ID})) == "invalid_arguments"
        assert tool.parameters["required"] == ["task_id", "status"]
        assert not store.calls

    async def test_unknown_status_is_invalid(self) -> None:
        tool = AgentCompleteTaskTool(FakeTaskStore({_ID: "pending"}))  # type: ignore[arg-type]

        assert _code(await tool.execute({"task_id": _ID, "status": "toggle"})) == (
            "invalid_arguments"
        )

    async def test_unknown_id_is_not_found(self) -> None:
        tool = AgentCompleteTaskTool(FakeTaskStore())  # type: ignore[arg-type]

        assert _code(await tool.execute({"task_id": _ID, "status": "done"})) == "not_found"


# ---------------------------------------------------------------------------
# task.delete_task
# ---------------------------------------------------------------------------


def _task(status: str = "pending") -> dict[str, object]:
    return {"id": _ID, "title": "Pagar la luz", "status": status}


class TestDeleteTask:
    async def test_without_confirmation_asks_and_deletes_nothing(self) -> None:
        # Mismo patrón que calendar.delete_event y memory.delete: sin confirmed=true no borra.
        store = FakeTaskStore({_ID: "pending"})
        tool = AgentDeleteTaskTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"task_id": _ID})

        assert result["status"] == "confirmation_required"
        assert result["action"] == "task.delete_task"
        assert result["target"] == _task()
        assert _ID in store.statuses

    async def test_confirmed_deletes_and_returns_what_it_deleted(self) -> None:
        store = FakeTaskStore({_ID: "done"})
        tool = AgentDeleteTaskTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"task_id": _ID, "confirmed": True})

        assert result == {"deleted": _task("done")}
        assert store.statuses == {}

    async def test_confirmed_result_compacts_to_deleted(self) -> None:
        # El registro de acciones lo cuenta como baja: regenerar o editar el turno la
        # arrastra (lasting_actions) como cualquier otro borrado.
        tool = AgentDeleteTaskTool(FakeTaskStore({_ID: "pending"}))  # type: ignore[arg-type]
        arguments: dict[str, object] = {"task_id": _ID, "confirmed": True}
        result = await tool.execute(arguments)

        compacted = compact_actions(
            [{"id": "tc-1", "name": tool.name, "arguments": arguments, "result": result}]
        )

        assert compacted is not None
        assert [(a.name, a.status, a.id, a.effect) for a in compacted] == [
            ("task.delete_task", "ok", _ID, "deleted")
        ]

    @pytest.mark.parametrize("confirmed", [False, True])
    async def test_unknown_id_is_not_found(self, confirmed: bool) -> None:
        tool = AgentDeleteTaskTool(FakeTaskStore())  # type: ignore[arg-type]

        result = await tool.execute({"task_id": _ID, "confirmed": confirmed})

        assert _code(result) == "not_found"

    @pytest.mark.parametrize(
        "args",
        [{"task_id": "7"}, {"confirmed": True}, {"task_id": _ID, "user_id": _ID}],
    )
    async def test_bad_args_are_invalid_arguments(self, args: dict[str, object]) -> None:
        store = FakeTaskStore({_ID: "pending"})
        tool = AgentDeleteTaskTool(store)  # type: ignore[arg-type]

        assert _code(await tool.execute(args)) == "invalid_arguments"
        assert _ID in store.statuses


# ---------------------------------------------------------------------------
# reminder.update / reminder.cancel
# ---------------------------------------------------------------------------


def _reminder(**fields: Any) -> dict[str, object]:
    return {
        "id": _ID,
        "text": "Llamar a mamá",
        "remind_at": "2026-12-09T13:00:00Z",
        "status": "pending",
        **fields,
    }


# «Ahora» fijo de los tests de reminder.update: 8 de diciembre, 09:00 en Argentina.
_NOW = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)


def _update_reminder_tool(store: FakeReminderStore) -> AgentUpdateReminderTool:
    return AgentUpdateReminderTool(store, tz=_AR, now=lambda: _NOW)  # type: ignore[arg-type]


class TestUpdateReminder:
    async def test_new_future_time_rearms_a_sent_reminder(self) -> None:
        # Mover un aviso ya enviado a otra hora futura lo vuelve a dejar pendiente.
        store = FakeReminderStore({_ID: _reminder(status="sent")})

        result = await _update_reminder_tool(store).execute(
            {"reminder_id": _ID, "when": "2026-12-10T10:00:00"}
        )

        assert "error" not in result
        assert result["changed"] is True
        assert store.updates == [
            {
                "remind_at": datetime(2026, 12, 10, 13, 0, tzinfo=UTC),
                "status": ReminderStatus.PENDING,
            }
        ]

    async def test_same_time_does_not_rearm_a_sent_reminder(self) -> None:
        # Reenviar la misma hora no lo vuelve a disparar: ya se mandó.
        store = FakeReminderStore({_ID: _reminder(status="sent")})

        result = await _update_reminder_tool(store).execute(
            {"reminder_id": _ID, "when": "2026-12-09T10:00:00"}
        )

        assert result["changed"] is False
        assert result["status"] == "sent"
        assert not store.updates

    @pytest.mark.parametrize("when", ["2026-12-08T08:59:00", "2026-12-08T09:00:00"])
    async def test_past_or_present_time_is_invalid(self, when: str) -> None:
        store = FakeReminderStore({_ID: _reminder(status="sent")})

        result = await _update_reminder_tool(store).execute({"reminder_id": _ID, "when": when})

        assert _code(result) == "invalid_arguments"
        assert not store.updates

    async def test_text_only_keeps_the_status(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})

        result = await _update_reminder_tool(store).execute(
            {"reminder_id": _ID, "text": "Llamar a papá"}
        )

        assert store.updates == [{"text": "Llamar a papá"}]
        assert result["changed"] is True

    async def test_same_text_reports_no_change(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})

        result = await _update_reminder_tool(store).execute(
            {"reminder_id": _ID, "text": "Llamar a mamá"}
        )

        assert result["changed"] is False
        assert not store.updates

    @pytest.mark.parametrize(
        "args",
        [
            {"reminder_id": _ID},
            {"reminder_id": _ID, "text": ""},
            {"reminder_id": "x", "text": "y"},
            {"reminder_id": _ID, "when": 1765370000},
        ],
    )
    async def test_bad_args_are_invalid_arguments(self, args: dict[str, object]) -> None:
        store = FakeReminderStore({_ID: _reminder()})
        tool = AgentUpdateReminderTool(store, tz=_AR)  # type: ignore[arg-type]

        assert _code(await tool.execute(args)) == "invalid_arguments"
        assert not store.updates

    async def test_unknown_id_is_not_found(self) -> None:
        tool = AgentUpdateReminderTool(FakeReminderStore(), tz=_AR)  # type: ignore[arg-type]

        assert _code(await tool.execute({"reminder_id": _ID, "text": "x"})) == "not_found"


class TestCancelReminder:
    async def test_without_confirmation_asks_and_deletes_nothing(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})
        tool = AgentCancelReminderTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"reminder_id": _ID})

        assert result["status"] == "confirmation_required"
        assert result["action"] == "reminder.cancel"
        assert result["target"] == _reminder()
        assert _ID in store.rows

    async def test_confirmed_deletes_and_returns_what_it_deleted(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})
        tool = AgentCancelReminderTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"reminder_id": _ID, "confirmed": True})

        assert result == {"deleted": _reminder()}
        assert store.rows == {}

    async def test_unknown_id_is_not_found(self) -> None:
        tool = AgentCancelReminderTool(FakeReminderStore())  # type: ignore[arg-type]

        result = await tool.execute({"reminder_id": _ID, "confirmed": True})

        assert _code(result) == "not_found"


# ---------------------------------------------------------------------------
# Registries
# ---------------------------------------------------------------------------


def test_registries_carry_the_new_tools() -> None:
    names = {
        spec.name
        for reg, ns in (
            (calendar_registry(FakeEventStore()), "calendar"),  # type: ignore[arg-type]
            (task_registry(FakeTaskStore()), "task"),  # type: ignore[arg-type]
            (reminder_registry(FakeReminderStore()), "reminder"),  # type: ignore[arg-type]
        )
        for spec in reg.specs_for([ns])
    }
    assert {
        "calendar.update_event",
        "calendar.delete_event",
        "task.complete_task",
        "task.delete_task",
        "reminder.update",
        "reminder.cancel",
    } <= names


def test_id_args_say_where_the_id_comes_from() -> None:
    for tool, field, source in (
        (AgentUpdateEventTool(FakeEventStore()), "event_id", "calendar.list_events"),  # type: ignore[arg-type]
        (AgentDeleteEventTool(FakeEventStore()), "event_id", "calendar.list_events"),  # type: ignore[arg-type]
        (AgentCompleteTaskTool(FakeTaskStore()), "task_id", "task.list_tasks"),  # type: ignore[arg-type]
        (AgentDeleteTaskTool(FakeTaskStore()), "task_id", "task.list_tasks"),  # type: ignore[arg-type]
        (AgentUpdateReminderTool(FakeReminderStore()), "reminder_id", "reminder.list"),  # type: ignore[arg-type]
        (AgentCancelReminderTool(FakeReminderStore()), "reminder_id", "reminder.list"),  # type: ignore[arg-type]
    ):
        description = tool.parameters["properties"][field]["description"]  # type: ignore[index]
        assert source in description, tool.name


# ---------------------------------------------------------------------------
# INTEGRATION — stores reales: un id ajeno nunca toca la fila del otro usuario
# ---------------------------------------------------------------------------


async def _seed(session: AsyncSession) -> tuple[UUID, UUID, CalendarEvent, Task, Reminder]:
    mine, other = User(), User()
    session.add_all([mine, other])
    await session.flush()
    start = datetime(2026, 12, 10, 13, 0, tzinfo=UTC)
    event = CalendarEvent(
        user_id=other.id,
        title="Turno ajeno",
        start_at=start,
        duration_min=60,
        status=EventStatus.CONFIRMED,
        all_day=False,
    )
    task = Task(user_id=other.id, title="Tarea ajena", status=TaskStatus.PENDING)
    reminder = Reminder(
        user_id=other.id, text="Aviso ajeno", remind_at=start, status=ReminderStatus.PENDING
    )
    session.add_all([event, task, reminder])
    await session.flush()
    return mine.id, other.id, event, task, reminder


@pytest.mark.integration
async def test_integration_foreign_ids_are_not_found_and_untouched(
    db_session: AsyncSession,
) -> None:
    mine, _other, event, task, reminder = await _seed(db_session)
    event_id, task_id, reminder_id = event.id, task.id, reminder.id
    events = CalendarEventStore(db_session, mine)
    tasks = TaskStore(db_session, mine)
    reminders = ReminderStore(db_session, mine)

    results = [
        await AgentUpdateEventTool(events, tz=_AR).execute(
            {"event_id": str(event.id), "title": "pisado"}
        ),
        await AgentDeleteEventTool(events).execute({"event_id": str(event.id), "confirmed": True}),
        await AgentCompleteTaskTool(tasks).execute({"task_id": str(task.id), "status": "done"}),
        await AgentDeleteTaskTool(tasks).execute({"task_id": str(task.id), "confirmed": True}),
        await AgentUpdateReminderTool(reminders, tz=_AR).execute(
            {"reminder_id": str(reminder.id), "text": "pisado"}
        ),
        await AgentCancelReminderTool(reminders).execute(
            {"reminder_id": str(reminder.id), "confirmed": True}
        ),
    ]

    assert [_code(r) for r in results] == ["not_found"] * 6
    db_session.expire_all()
    assert (await db_session.get(CalendarEvent, event_id)).title == "Turno ajeno"  # type: ignore[union-attr]
    assert (await db_session.get(Task, task_id)).status == TaskStatus.PENDING  # type: ignore[union-attr]
    assert (await db_session.get(Reminder, reminder_id)).text == "Aviso ajeno"  # type: ignore[union-attr]


@pytest.mark.integration
async def test_integration_own_rows_are_edited_completed_and_deleted(
    db_session: AsyncSession,
) -> None:
    _mine, owner, event, task, reminder = await _seed(db_session)
    events = CalendarEventStore(db_session, owner)
    reminders = ReminderStore(db_session, owner)

    moved = await AgentUpdateEventTool(events, tz=_AR).execute(
        {"event_id": str(event.id), "start_at": "2026-12-11T09:30:00"}
    )
    done = await AgentCompleteTaskTool(TaskStore(db_session, owner)).execute(
        {"task_id": str(task.id), "status": "done"}
    )
    changed = await AgentUpdateReminderTool(reminders, tz=_AR).execute(
        {"reminder_id": str(reminder.id), "text": "Aviso nuevo"}
    )
    deleted = await AgentDeleteEventTool(events).execute(
        {"event_id": str(event.id), "confirmed": True}
    )
    cancelled = await AgentCancelReminderTool(reminders).execute(
        {"reminder_id": str(reminder.id), "confirmed": True}
    )
    task_id = task.id
    task_deleted = await AgentDeleteTaskTool(TaskStore(db_session, owner)).execute(
        {"task_id": str(task_id), "confirmed": True}
    )

    assert moved["start_at"] == "2026-12-11T12:30:00Z"
    assert done["status"] == "done"
    assert done["changed"] is True
    assert changed["text"] == "Aviso nuevo"
    assert deleted["deleted"]["id"] == str(event.id)  # type: ignore[index]
    assert cancelled["deleted"]["text"] == "Aviso nuevo"  # type: ignore[index]
    assert task_deleted["deleted"]["status"] == "done"  # type: ignore[index]
    assert await db_session.get(Task, task_id) is None
    left = await db_session.execute(select(CalendarEvent).where(CalendarEvent.id == event.id))
    assert left.scalars().first() is None


@pytest.mark.integration
async def test_integration_sent_reminder_only_rearms_on_a_new_future_time(
    db_session: AsyncSession,
) -> None:
    _mine, owner, _event, _task, reminder = await _seed(db_session)
    reminder.status = ReminderStatus.SENT
    await db_session.flush()
    tool = AgentUpdateReminderTool(ReminderStore(db_session, owner), tz=_AR, now=lambda: _NOW)

    same = await tool.execute({"reminder_id": str(reminder.id), "when": "2026-12-10T10:00:00"})
    past = await tool.execute({"reminder_id": str(reminder.id), "when": "2026-12-01T10:00:00"})
    moved = await tool.execute({"reminder_id": str(reminder.id), "when": "2026-12-11T10:00:00"})

    assert same["changed"] is False
    assert same["status"] == "sent"
    assert _code(past) == "invalid_arguments"
    assert moved["changed"] is True
    assert moved["status"] == "pending"
    assert moved["remind_at"] == "2026-12-11T13:00:00Z"


class TestRepeatingReminder:
    """``reminder.update`` y ``reminder.set`` con repetición (ADR-042 D4b)."""

    async def test_update_sets_and_stops_the_rule(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})
        tool = _update_reminder_tool(store)
        result = await tool.execute({"reminder_id": str(_ID), "recurrence": "FREQ=DAILY"})
        assert result["changed"] is True
        assert result["recurrence"] == "RRULE:FREQ=DAILY"
        store.rows[_ID] = result
        same = await tool.execute({"reminder_id": str(_ID), "recurrence": "RRULE:FREQ=DAILY"})
        assert same["changed"] is False
        stopped = await tool.execute({"reminder_id": str(_ID), "stop_repeating": True})
        assert stopped["recurrence"] is None

    async def test_a_past_hour_is_fine_only_if_it_repeats(self) -> None:
        store = FakeReminderStore({_ID: _reminder()})
        tool = _update_reminder_tool(store)
        past = (_NOW - timedelta(hours=1)).isoformat()
        rejected = await tool.execute({"reminder_id": str(_ID), "when": past})
        assert rejected["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        accepted = await tool.execute(
            {"reminder_id": str(_ID), "when": past, "recurrence": "RRULE:FREQ=DAILY"}
        )
        assert accepted["changed"] is True

    @pytest.mark.parametrize(
        "arguments",
        [
            {"recurrence": "RRULE:FREQ=HOURLY"},
            {"recurrence": "RRULE:FREQ=DAILY", "stop_repeating": True},
            {"stop_repeating": False},
        ],
    )
    async def test_invalid_arguments(self, arguments: dict[str, object]) -> None:
        tool = _update_reminder_tool(FakeReminderStore({_ID: _reminder()}))
        result = await tool.execute({"reminder_id": str(_ID), **arguments})
        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert "HOURLY" not in str(result)
