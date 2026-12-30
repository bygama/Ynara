"""Los topes al buscar en la agenda desde el chat, sin DB (UNIT): qué queda afuera y si se avisa."""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.dialects import postgresql

from app.core.recurrence import MAX_SERIES_COST, occurrences_between
from app.enums import EventSource, EventStatus
from app.llm.tools.base import AGENT_LIST_RESULT_LIMIT
from app.llm.tools.calendar import AgentListEventsTool
from app.models.calendar_event import CalendarEvent
from app.services import calendar
from app.services.calendar import _MAX_WHOLE_DAYS, CalendarEventStore

_NOW = datetime(2026, 12, 30, tzinfo=UTC)
# Una serie válida que ocupa casi un cuarto del costo de la cuenta.
_LONG = ["EXDATE:" + ",".join(["20200101T000000Z"] * 29)] * 49


def _series(title: str, *lines: str) -> CalendarEvent:
    return CalendarEvent(
        id=uuid.uuid4(),
        title=title,
        start_at=_NOW - timedelta(days=30),
        duration_min=60,
        status=EventStatus.CONFIRMED,
        all_day=False,
        source=EventSource.YNARA,
        time_zone="UTC",
        recurrence=["RRULE:FREQ=DAILY", *lines],
    )


def _single(n: int) -> CalendarEvent:
    event = _series(f"Suelto {n}")
    event.start_at, event.recurrence = _NOW + timedelta(minutes=n), None
    return event


def _session(
    series: list[CalendarEvent],
    single: list[CalendarEvent] | None = None,
    whole_days: list[CalendarEvent] | None = None,
) -> MagicMock:
    """Lo que contesta la base, en orden.

    Los sueltos, los de día completo que empezaron antes, las series y, para la segunda
    pregunta, las series.
    """
    session = MagicMock()
    session.execute = AsyncMock(
        side_effect=[
            MagicMock(scalars=lambda rows=rows: rows)
            for rows in (single or [], whole_days or [], series, series)
        ]
    )
    session.scalar = AsyncMock(return_value=False)
    return session


async def _search(session: MagicMock, days: int = 1) -> dict[str, object]:
    tool = AgentListEventsTool(CalendarEventStore(session, uuid.uuid4()), tz="UTC")
    return await tool.execute(
        {"from_dt": _NOW.isoformat(), "to_dt": (_NOW + timedelta(days=days)).isoformat()}
    )


def _titles(result: dict[str, object]) -> list[object]:
    return [event["title"] for event in result["events"]]  # type: ignore[attr-defined]


async def test_a_series_that_costs_too_much_is_skipped_and_the_model_is_told() -> None:
    fit = MAX_SERIES_COST // sum(map(len, _LONG))
    long = [_series(f"Larga {n}", *_LONG) for n in range(fit + 5)]

    # La corta es la más vieja: va después de las que no entran.
    result = await _search(_session([*long, _series("Corta")]))

    assert _titles(result) == [*(f"Larga {n}" for n in range(fit)), "Corta"]
    assert str(result["note"]).startswith("No se revisó toda la agenda")


@pytest.mark.parametrize(("count", "cut"), [(50, False), (51, True)])
async def test_the_model_is_told_when_there_are_too_many_series(count: int, cut: bool) -> None:
    session = _session([_series(f"Serie {n}") for n in range(count)])
    result = await _search(session)
    assert len(_titles(result)) == 50
    assert ("note" in result) is cut
    # Para saber si hay más hay que pedir una de más.
    assert 51 in session.execute.await_args_list[2].args[0].compile().params.values()


@pytest.mark.parametrize("extra", [0, 1])
async def test_the_model_is_told_when_rows_are_cut(extra: int) -> None:
    session = _session([], [_single(n) for n in range(AGENT_LIST_RESULT_LIMIT + extra)])
    result = await _search(session)
    assert len(_titles(result)) == AGENT_LIST_RESULT_LIMIT
    assert ("note" in result) is bool(extra)
    params = session.execute.await_args_list[0].args[0].compile().params
    assert AGENT_LIST_RESULT_LIMIT + 1 in params.values()


async def test_a_series_that_pushes_a_row_out_counts_as_a_cut() -> None:
    session = _session([_series("Serie")], [_single(n) for n in range(AGENT_LIST_RESULT_LIMIT)])
    result = await _search(session)
    assert len(_titles(result)) == AGENT_LIST_RESULT_LIMIT
    assert "note" in result


async def test_without_a_cut_the_result_is_only_the_events() -> None:
    result = await _search(_session([_series("Serie")]))
    assert list(result) == ["events"]


async def test_ended_series_are_left_out_by_the_query() -> None:
    """Las que terminaron antes de la ventana no ocupan lugar. El margen es por el huso."""
    session = _session([])
    await _search(session)
    stmt = session.execute.await_args_list[2].args[0].compile(dialect=postgresql.dialect())
    assert "UNTIL=([0-9]{8})" in stmt.params.values()
    assert "20261228" in stmt.params.values()


async def test_series_are_expanded_in_another_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    threads: list[int] = []

    def _expand(*args: object, **kwargs: object) -> list[datetime]:
        threads.append(threading.get_ident())
        return occurrences_between(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(calendar, "occurrences_between", _expand)
    await _search(_session([_series("Serie")]))
    # En la lista y en la pregunta de si hay más adelante.
    assert len(threads) >= 2
    assert threading.get_ident() not in threads


def _trip(title: str = "Viaje") -> CalendarEvent:
    """Suelto, de tres días: empezó ayer."""
    event = _single(0)
    event.title, event.start_at, event.duration_min = title, _NOW - timedelta(days=1), 3 * 1440
    return event


async def test_an_event_in_progress_goes_first_with_its_own_start() -> None:
    session = _session([], [_single(1), _trip()])
    result = await _search(session)
    assert _titles(result) == ["Viaje", "Suelto 1"]
    assert result["events"][0]["start_at"] == "2026-12-29T00:00:00Z"  # type: ignore[index]
    assert "note" not in result
    sql = str(session.execute.await_args_list[0].args[0].compile(dialect=postgresql.dialect()))
    assert "make_interval" in sql
    # Con el tope, la base da primero los que arrancan en la ventana.
    assert "ORDER BY calendar_events.start_at <" in sql


async def test_events_in_progress_do_not_push_out_the_ones_that_start() -> None:
    starting = [_single(n) for n in range(AGENT_LIST_RESULT_LIMIT - 1)]
    result = await _search(_session([_series("Serie")], [*starting, _trip()]))
    assert "Viaje" not in _titles(result)
    assert {"Serie", "Suelto 48"} <= set(_titles(result))
    assert "note" in result


@pytest.mark.parametrize(
    ("minutes", "titles"),
    [(3 * 1440, ["Viaje"]), (1440, [])],
    ids=["en-curso", "termina-al-empezar-la-ventana"],
)
async def test_a_series_in_progress_shows_the_date_it_started(
    minutes: int, titles: list[str]
) -> None:
    trip = _series("Viaje")
    trip.start_at, trip.duration_min = _NOW - timedelta(days=8), minutes
    trip.recurrence = ["RRULE:FREQ=WEEKLY"]
    session = _session([trip])

    result = await _search(session)

    assert _titles(result) == titles
    if titles:
        event = result["events"][0]  # type: ignore[index]
        assert event["start_at"] == "2026-12-29T00:00:00Z"
        assert "dates" not in event
    # Ya salió: que siga la semana que viene no es novedad. Si no salió, sí.
    assert ("Hay eventos después" in str(result.get("note"))) is not bool(titles)


async def test_in_progress_counts_real_hours_when_the_clock_changes() -> None:
    """Santiago, 6/9/2026: el reloj salta de las 0 a la 1 y la noche dura una hora menos."""
    zone = ZoneInfo("America/Santiago")
    watch = _series("Guardia")
    watch.start_at = datetime(2026, 8, 29, 22, 30, tzinfo=zone).astimezone(UTC)
    watch.time_zone, watch.duration_min = "America/Santiago", 600
    watch.recurrence = ["RRULE:FREQ=WEEKLY"]

    # Termina a las 9:30 del reloj nuevo.
    for hour, minute, shown in ((9, 15, True), (9, 30, False)):
        start = datetime(2026, 9, 6, hour, minute, tzinfo=zone)
        events, _ = await CalendarEventStore(_session([watch]), uuid.uuid4()).list_events(
            start, start + timedelta(hours=1)
        )
        assert bool(events) is shown


_BUENOS_AIRES = ZoneInfo("America/Argentina/Buenos_Aires")
_SANTIAGO = ZoneInfo("America/Santiago")


@pytest.mark.parametrize("recurrence", [None, ["RRULE:FREQ=WEEKLY"]], ids=["suelto", "serie"])
@pytest.mark.parametrize(
    ("start", "minutes", "asked", "shown"),
    [
        (datetime(2026, 12, 29, 9, tzinfo=_BUENOS_AIRES), 1440, (29, 22), True),
        (datetime(2026, 12, 29, 9, tzinfo=_BUENOS_AIRES), 1440, (30, 0), False),
        # Menos de un día guardado: ocupa el día igual.
        (datetime(2026, 12, 29, 9, tzinfo=_BUENOS_AIRES), 60, (29, 22), True),
        (datetime(2026, 12, 28, 9, tzinfo=_BUENOS_AIRES), 3 * 1440, (30, 23), True),
        (datetime(2026, 12, 28, 9, tzinfo=_BUENOS_AIRES), 3 * 1440, (31, 0), False),
        # El 4/4 dura 25 horas en Santiago; el 6/9, 23, y empieza a la 1.
        (datetime(2026, 4, 4, tzinfo=_SANTIAGO), 1440, (4, 23), True),
        (datetime(2026, 4, 4, tzinfo=_SANTIAGO), 1440, (5, 0), False),
        (datetime(2026, 9, 5, 9, tzinfo=_SANTIAGO), 1440, (6, 1), False),
        (datetime(2026, 9, 6, 1, tzinfo=_SANTIAGO), 1440, (7, 0), False),
    ],
)
async def test_a_whole_day_event_ends_at_midnight(
    start: datetime, minutes: int, asked: tuple[int, int], shown: bool, recurrence: list[str] | None
) -> None:
    """El de día completo termina a la medianoche de su huso, aunque se haya guardado con hora."""
    event = _series("Feriado")
    event.start_at, event.duration_min = start.astimezone(UTC), minutes
    event.time_zone, event.all_day = str(start.tzinfo), True
    event.recurrence = recurrence
    session = _session([event]) if recurrence else _session([], [], [event])
    # ``fold``: la última de las dos veces que el reloj marca las 23 el día de 25 horas.
    since = start.replace(day=asked[0], hour=asked[1], fold=1)

    events, cut = await CalendarEventStore(session, uuid.uuid4()).list_events(
        since.astimezone(UTC), since.astimezone(UTC) + timedelta(hours=1)
    )

    assert (bool(events), cut) == (shown, False)


@pytest.mark.parametrize(("hour", "shown"), [(23, True), (0, False)])
async def test_a_whole_day_event_without_a_zone_follows_the_person(hour: int, shown: bool) -> None:
    madrid = ZoneInfo("Europe/Madrid")
    event = _single(0)
    event.start_at = datetime(2026, 12, 29, tzinfo=madrid).astimezone(UTC)
    event.duration_min, event.time_zone, event.all_day = 1440, None, True
    since = datetime(2026, 12, 29 if hour else 30, hour, tzinfo=madrid)
    tool = AgentListEventsTool(
        CalendarEventStore(_session([], [], [event]), uuid.uuid4()), tz="Europe/Madrid"
    )

    result = await tool.execute(
        {"from_dt": since.isoformat(), "to_dt": (since + timedelta(minutes=30)).isoformat()}
    )

    assert bool(_titles(result)) is shown


async def test_ended_whole_days_do_not_take_a_place_nor_count_as_a_cut() -> None:
    def _whole_day(title: str, days: int) -> CalendarEvent:
        event = _single(0)
        event.title, event.all_day, event.duration_min = title, True, days * 1440
        event.start_at = _NOW - timedelta(hours=15)
        return event

    ended = [_whole_day(f"Ayer {n}", 1) for n in range(AGENT_LIST_RESULT_LIMIT + 1)]
    starting = [_single(n) for n in range(AGENT_LIST_RESULT_LIMIT - 1)]
    session = _session([], starting, [*ended, _whole_day("Viaje", 3)])

    result = await _search(session)

    assert _titles(result) == ["Viaje", *(event.title for event in starting)]
    assert "note" not in result
    # Se filtran acá: la consulta los trae todos, y la otra no los repite.
    capped, whole_days = (
        str(call.args[0].compile(dialect=postgresql.dialect()))
        for call in session.execute.await_args_list[:2]
    )
    assert "LIMIT" in capped and "NOT (calendar_events.all_day IS true" in capped
    assert "all_day IS true" in whole_days


async def test_too_many_whole_days_before_the_window_count_as_a_cut() -> None:
    def _whole_day(n: int) -> CalendarEvent:
        event = _single(-24)
        event.title, event.all_day, event.duration_min = f"Viaje {n}", True, 3 * 1440
        return event

    full = [_whole_day(n) for n in range(_MAX_WHOLE_DAYS)]

    for whole_days, expected in ((full, False), ([*full, _whole_day(-1)], True)):
        store = CalendarEventStore(_session([], [], whole_days), uuid.uuid4())
        found, cut = await store.list_events(_NOW, _NOW + timedelta(days=1))
        assert (len(found), cut) == (_MAX_WHOLE_DAYS, expected)


async def test_a_series_with_a_date_in_the_window_does_not_add_the_previous_one() -> None:
    night = _series("Guardia")
    night.start_at, night.duration_min = _NOW - timedelta(days=30, hours=2), 480
    result = await _search(_session([night]))
    event = result["events"][0]  # type: ignore[index]
    assert event["start_at"] == "2026-12-30T22:00:00Z"
    assert "dates" not in event


async def test_a_rule_that_cannot_be_evaluated_counts_as_not_checked() -> None:
    last_workday = _series("Cierre")
    last_workday.recurrence = ["RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"]
    result = await _search(_session([last_workday]))
    assert result["events"] == []
    assert "No se revisó toda la agenda" in str(result["note"])


@pytest.mark.parametrize(
    ("rule", "days", "cut"),
    [
        # La próxima cae en dos años: no se llega a ver.
        ("RRULE:FREQ=YEARLY;INTERVAL=2", 800, True),
        ("RRULE:FREQ=YEARLY;INTERVAL=2", 366, False),
        # Trae más fechas de las que muestra: ya lo dice ``more_dates``.
        ("RRULE:FREQ=DAILY", 800, False),
    ],
)
async def test_a_window_cut_to_a_year_counts_as_not_checked(
    rule: str, days: int, cut: bool
) -> None:
    series = _series("Serie")
    series.recurrence = [rule]
    result = await _search(_session([series]), days=days)
    assert ("No se revisó toda la agenda" in str(result.get("note"))) is cut
