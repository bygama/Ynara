"""Los topes al buscar en la agenda desde el chat, sin DB (UNIT): qué queda afuera y si se avisa."""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql

from app.core.recurrence import MAX_SERIES_COST, event_starts
from app.enums import EventSource, EventStatus
from app.llm.tools.base import AGENT_LIST_RESULT_LIMIT
from app.llm.tools.calendar import AgentListEventsTool
from app.models.calendar_event import CalendarEvent
from app.services import calendar
from app.services.calendar import CalendarEventStore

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


def _session(series: list[CalendarEvent], single: list[CalendarEvent] | None = None) -> MagicMock:
    """Lo que contesta la base: los sueltos, las series y, para la segunda pregunta, las series."""
    session = MagicMock()
    session.execute = AsyncMock(
        side_effect=[
            MagicMock(scalars=lambda rows=rows: rows) for rows in (single or [], series, series)
        ]
    )
    session.scalar = AsyncMock(return_value=False)
    return session


async def _search(session: MagicMock) -> dict[str, object]:
    tool = AgentListEventsTool(CalendarEventStore(session, uuid.uuid4()), tz="UTC")
    return await tool.execute(
        {"from_dt": _NOW.isoformat(), "to_dt": (_NOW + timedelta(days=1)).isoformat()}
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
    assert 51 in session.execute.await_args_list[1].args[0].compile().params.values()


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
    stmt = session.execute.await_args_list[1].args[0].compile(dialect=postgresql.dialect())
    assert "UNTIL=([0-9]{8})" in stmt.params.values()
    assert "20261229" in stmt.params.values()


async def test_series_are_expanded_in_another_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    threads: list[int] = []

    def _expand(*args: object, **kwargs: object) -> list[datetime]:
        threads.append(threading.get_ident())
        return event_starts(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(calendar, "event_starts", _expand)
    await _search(_session([_series("Serie")]))
    # En la lista y en la pregunta de si hay más adelante.
    assert len(threads) >= 2
    assert threading.get_ident() not in threads
