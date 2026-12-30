"""«Cómo te fue hoy» y cuándo se completó una tarea, sin DB (UNIT)."""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.dialects import postgresql

from app.enums import TaskPriority, TaskStatus
from app.models.task import Task
from app.schemas.today import RecapOut
from app.services import calendar, today
from app.services.calendar import CalendarEventStore
from app.services.tasks import TaskStore

_BA = "America/Argentina/Buenos_Aires"
# 21/6 a las 22:00 en Buenos Aires; en UTC ya es el 22.
_NOW = datetime(2026, 6, 22, 1, 0, tzinfo=UTC)


def _task(status: TaskStatus, completed_at: datetime | None = None) -> Task:
    return Task(
        id=uuid.uuid4(),
        title="Comprar pan",
        status=status,
        priority=TaskPriority.NORMAL,
        completed_at=completed_at,
    )


def _session(rows: list[Any]) -> MagicMock:
    result = MagicMock()
    result.scalars.return_value.first.return_value = rows[0] if rows else None
    result.__iter__.side_effect = lambda: iter(rows)
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    session.flush, session.refresh = AsyncMock(), AsyncMock()
    return session


@pytest.mark.parametrize("via", ["set_status", "update_task"])
async def test_the_date_follows_the_check(via: str) -> None:
    """El check de la app y la tool del chat pasan por la misma regla."""
    task = _task(TaskStatus.PENDING)
    store = TaskStore(_session([task]), uuid.uuid4())

    async def _set(status: TaskStatus) -> None:
        if via == "set_status":
            await store.set_status(task.id, status)
        else:
            await store.update_task(task.id, {"status": status})

    before = datetime.now(UTC)
    await _set(TaskStatus.DONE)
    done_at = task.completed_at
    assert done_at is not None and before <= done_at <= datetime.now(UTC)
    await _set(TaskStatus.DONE)
    assert task.completed_at is done_at
    await _set(TaskStatus.PENDING)
    assert (task.status, task.completed_at) == (TaskStatus.PENDING, None)


async def test_an_old_done_task_does_not_get_a_date() -> None:
    task = _task(TaskStatus.DONE)
    store = TaskStore(_session([task]), uuid.uuid4())
    await store.update_task(task.id, {"status": TaskStatus.DONE, "title": "Otra cosa"})
    assert (task.title, task.completed_at) == ("Otra cosa", None)


async def test_day_events_expand_series_in_order() -> None:
    start, end = _NOW - timedelta(hours=22), _NOW + timedelta(hours=2)
    rows = [
        (_NOW, 90, "Cena", None, None),
        (_NOW - timedelta(days=7, hours=5), 60, "Clase", ["RRULE:FREQ=WEEKLY"], _BA),
        (_NOW - timedelta(days=6), 60, "Otro día", ["RRULE:FREQ=WEEKLY"], _BA),
    ]
    found = await CalendarEventStore(_session(rows), uuid.uuid4()).list_starts(start, end, tz=_BA)
    assert found == [
        (_NOW - timedelta(hours=5), _NOW - timedelta(hours=4), "Clase"),
        (_NOW, _NOW + timedelta(minutes=90), "Cena"),
    ]


async def test_series_are_expanded_off_the_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    threads: list[int] = []
    real = calendar.events_starts

    def spy(*args: Any, **kwargs: Any) -> list[list[datetime]]:
        threads.append(threading.get_ident())
        return real(*args, **kwargs)

    monkeypatch.setattr(calendar, "events_starts", spy)
    rows = [(_NOW, 90, "Cena", None, None)]
    store = CalendarEventStore(_session(rows), uuid.uuid4())
    assert len(await store.list_starts(_NOW, _NOW + timedelta(hours=2), tz=_BA)) == 1
    assert threads and threads[0] != threading.get_ident()


def _where(session: MagicMock) -> str:
    """La consulta con los valores puestos, en una sola línea."""
    [call] = session.execute.await_args_list
    sql = call.args[0].compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})
    return " ".join(str(sql).split()).split(" WHERE ")[1]


async def test_the_queries_ask_only_for_their_own_day() -> None:
    user_id = uuid.uuid4()
    start, end = datetime(2026, 6, 21, 3, tzinfo=UTC), datetime(2026, 6, 22, 3, tzinfo=UTC)

    session = _session([])
    session.execute.return_value.scalars.return_value.all.return_value = []
    await TaskStore(session, user_id).list_done_between(start, end)
    assert _where(session).startswith(
        f"tasks.user_id = '{user_id}' AND tasks.status = 'done' "
        "AND tasks.completed_at >= '2026-06-21 03:00:00+00:00' "
        "AND tasks.completed_at < '2026-06-22 03:00:00+00:00' ORDER BY"
    )

    session = _session([])
    await CalendarEventStore(session, user_id).list_starts(start, end, tz=_BA)
    assert _where(session) == (
        f"calendar_events.user_id = '{user_id}' "
        "AND calendar_events.start_at < '2026-06-22 03:00:00+00:00' "
        "AND (calendar_events.start_at >= '2026-06-21 03:00:00+00:00' "
        "OR cardinality(calendar_events.recurrence) > 0) "
        "AND calendar_events.status != 'cancelled' "
        "ORDER BY calendar_events.start_at DESC, calendar_events.id LIMIT 100"
    )


async def _recap(
    monkeypatch: pytest.MonkeyPatch,
    *,
    done: list[str] | None = None,
    pending: int = 0,
    events: list[tuple[datetime, datetime, str]] | None = None,
) -> tuple[RecapOut, AsyncMock]:
    list_done = AsyncMock(return_value=[{"title": title} for title in done or []])
    monkeypatch.setattr(TaskStore, "list_done_between", list_done)
    monkeypatch.setattr(TaskStore, "count_pending", AsyncMock(return_value=pending))
    monkeypatch.setattr(CalendarEventStore, "list_starts", AsyncMock(return_value=events or []))
    return await today.build_recap(MagicMock(), uuid.uuid4(), now=_NOW, tz=_BA), list_done


async def test_today_is_the_day_of_the_person(monkeypatch: pytest.MonkeyPatch) -> None:
    recap, list_done = await _recap(monkeypatch, done=["Mail"])
    zone = ZoneInfo(_BA)
    list_done.assert_awaited_once_with(
        datetime(2026, 6, 21, tzinfo=zone), datetime(2026, 6, 22, tzinfo=zone)
    )
    assert recap.highlights == ["Cerraste: Mail"]
    assert recap.headline == "Cerraste todo lo del día. Bien ahí."


async def test_events_say_if_they_were_are_or_will_be(monkeypatch: pytest.MonkeyPatch) -> None:
    recap, _ = await _recap(
        monkeypatch,
        events=[
            (_NOW - timedelta(hours=22), _NOW + timedelta(hours=2), "Cumple de Caro"),
            (_NOW - timedelta(hours=9), _NOW - timedelta(hours=8), "Almuerzo"),
            (_NOW - timedelta(minutes=30), _NOW + timedelta(minutes=30), "Cena"),
            (_NOW + timedelta(hours=1), _NOW + timedelta(hours=3), "Película"),
        ],
    )
    assert recap.pending is True
    assert recap.highlights == [
        "Hoy: Cumple de Caro",
        "Tuviste: Almuerzo",
        "Hoy: Cena",
        "Más tarde: Película, 23:00",
    ]
    assert recap.headline == "Un día de agenda, sin pendientes."


async def test_a_long_day_says_how_much_is_left_out(monkeypatch: pytest.MonkeyPatch) -> None:
    recap, _ = await _recap(
        monkeypatch,
        done=[*(f"t{i}" for i in range(7)), "t0"],
        pending=2,
        events=[(_NOW - timedelta(hours=1), _NOW, f"e{i}") for i in range(6)],
    )
    assert recap.highlights == [
        *(f"Cerraste: t{i}" for i in range(5)),
        "Y 2 más que cerraste",
        *(f"Tuviste: e{i}" for i in range(5)),
        "Y 1 más en la agenda",
        "Te quedan 2 pendientes",
    ]


async def test_a_single_pending_goes_in_singular(monkeypatch: pytest.MonkeyPatch) -> None:
    recap, _ = await _recap(monkeypatch, pending=1)
    assert recap.highlights == ["Te queda 1 pendiente"]


async def test_an_empty_day_has_nothing_to_tell(monkeypatch: pytest.MonkeyPatch) -> None:
    recap, _ = await _recap(monkeypatch)
    assert (recap.pending, recap.headline, recap.highlights) == (False, None, [])
