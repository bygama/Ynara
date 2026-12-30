"""Mover una sola fecha de una serie, sin DB (UNIT): ``POST /v1/events/{id}/occurrences/move``.

Dos pedidos a la vez, contra Postgres, en ``tests/services/test_row_locks.py``.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.dialects import postgresql

from app.core.config import get_settings
from app.core.deps import get_db, get_token_store
from app.core.recurrence import event_starts
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.enums import EventSource, EventStatus, Mode
from app.main import app
from app.models.calendar_event import CalendarEvent

_USER, _ID = uuid.UUID(int=1), uuid.UUID(int=2)
_ZONE = "America/Argentina/Buenos_Aires"
_RULE = "RRULE:FREQ=WEEKLY"
_MOVE = {"occurrence_start": "2026-12-23T09:00:00-03:00", "start_at": "2026-12-24T11:30:00-03:00"}


def _series(**fields: object) -> CalendarEvent:
    """Los miércoles a las 9 en Buenos Aires, desde el 16 de diciembre de 2026."""
    base: dict[str, object] = {
        "title": "Clase",
        "start_at": datetime(2026, 12, 16, 12, tzinfo=UTC),
        "duration_min": 60,
        "status": EventStatus.TENTATIVE,
        "mode": Mode.ESTUDIO,
        "location": "Aula 3",
        "notes": "Llevar el TP",
        "meeting_url": "https://meet.example.com/abc",
        "time_zone": _ZONE,
        "all_day": False,
        "recurrence": [_RULE],
        "source": EventSource.YNARA,
    }
    return CalendarEvent(id=_ID, user_id=_USER, **{**base, **fields})


def _db(event: CalendarEvent | None) -> MagicMock:
    async def _refresh(row: CalendarEvent) -> None:
        # Lo que pone la base al insertar.
        row.id = row.id or uuid.uuid4()
        row.source = row.source or EventSource.YNARA

    result = MagicMock()
    result.scalars.return_value.first.return_value = event
    return MagicMock(
        execute=AsyncMock(return_value=result),
        refresh=AsyncMock(side_effect=_refresh),
        flush=AsyncMock(),
        commit=AsyncMock(),
    )


async def _move(
    db: MagicMock, body: dict[str, object], store: InMemoryTokenStore | None = None
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store or InMemoryTokenStore()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.post(
                f"/v1/events/{_ID}/occurrences/move",
                headers={"Authorization": f"Bearer {create_access_token(str(_USER))}"},
                json=body,
            )
    finally:
        app.dependency_overrides.clear()


def _days(series: dict[str, Any]) -> list[int]:
    """Los días en que cae la serie devuelta, en las tres primeras semanas."""
    start = datetime.fromisoformat(series["start_at"])
    zone = series["time_zone"]
    found = event_starts(
        start, series["recurrence"], tz=zone, from_dt=start, to_dt=start + timedelta(days=15)
    )
    return [at.astimezone(ZoneInfo(zone)).day for at in found]


def _assert_nothing_saved(db: MagicMock) -> None:
    db.add.assert_not_called()
    db.flush.assert_not_awaited()
    db.commit.assert_not_awaited()


async def test_the_series_skips_the_date_and_a_loose_event_takes_its_data() -> None:
    series = _series()
    db = _db(series)

    res = await _move(db, _MOVE)

    assert res.status_code == 200
    db.commit.assert_awaited_once()
    body = res.json()
    assert set(body) == {"series", "event"}
    assert body["series"]["id"] == str(_ID)
    assert body["series"]["recurrence"] == [_RULE, "EXDATE:20261223T120000Z"]
    assert _days(body["series"]) == [16, 30]
    event = body["event"]
    assert event["id"] != str(_ID)
    assert datetime.fromisoformat(event["start_at"]) == datetime(2026, 12, 24, 14, 30, tzinfo=UTC)
    assert event["recurrence"] is None
    same = set(event) - {"id", "start_at", "recurrence"}
    assert {k: event[k] for k in same} == {k: body["series"][k] for k in same}
    assert db.add.call_args.args[0].user_id == _USER


async def test_the_row_is_locked_and_only_searched_among_its_own() -> None:
    db = _db(_series())
    await _move(db, _MOVE)
    stmt = db.execute.await_args_list[0].args[0].compile(dialect=postgresql.dialect())
    assert str(stmt).endswith("FOR UPDATE")
    assert set(stmt.params.values()) == {_ID, _USER}


async def test_the_new_length_is_only_for_that_date() -> None:
    body = (await _move(_db(_series()), {**_MOVE, "duration_min": 90})).json()
    assert (body["series"]["duration_min"], body["event"]["duration_min"]) == (60, 90)


@pytest.mark.parametrize(
    ("zone", "first", "day", "start_at"),
    [
        (_ZONE, "2026-12-16T00:00:00-03:00", "2026-12-23T00:00:00-03:00", "20261223"),
        # Santiago, 6/9/2026: ese día empieza a la 1.
        ("America/Santiago", "2026-08-30T00:00:00-04:00", "2026-09-06T01:00:00-03:00", "20260906"),
        # Guardado con otra hora: la agenda muestra el día entero igual.
        (_ZONE, "2026-12-16T09:00:00-03:00", "2026-12-23T00:00:00-03:00", "20261223"),
    ],
    ids=["medianoche", "sin-medianoche", "con-hora"],
)
async def test_an_all_day_date_is_skipped_by_day(
    zone: str, first: str, day: str, start_at: str
) -> None:
    start = datetime.fromisoformat(first)
    series = _series(start_at=start, time_zone=zone, all_day=True, duration_min=1440)

    res = await _move(_db(series), {"occurrence_start": day, "start_at": day})

    assert res.status_code == 200
    body = res.json()
    assert body["series"]["recurrence"] == [_RULE, f"EXDATE;VALUE=DATE:{start_at}"]
    assert _days(body["series"]) == [start.day, (start + timedelta(days=14)).day]
    assert body["event"]["all_day"] is True


@pytest.mark.parametrize(
    ("fields", "occurrence_start"),
    [
        ({}, "2026-12-24T09:00:00-03:00"),
        ({}, "2026-12-23T10:00:00-03:00"),
        ({}, "2026-12-09T09:00:00-03:00"),
        ({"recurrence": [_RULE, "EXDATE:20261223T120000Z"]}, _MOVE["occurrence_start"]),
        ({"recurrence": [_RULE, "EXDATE;VALUE=DATE:20261223"]}, _MOVE["occurrence_start"]),
        ({"recurrence": [_RULE, "EXDATE:20261223T120000Z"], "all_day": True}, "2026-12-23T12:00Z"),
        ({"recurrence": None}, "2026-12-16T09:00:00-03:00"),
        ({"recurrence": []}, "2026-12-16T09:00:00-03:00"),
        # Una regla que no se evalúa deja su primera fecha en la agenda, con ``EXDATE`` o sin él.
        ({"recurrence": ["RRULE:FREQ=HOURLY"]}, "2026-12-16T09:00:00-03:00"),
        # Sin regla y con fracción de segundo, el ``EXDATE`` no sacaría la primera fecha.
        (
            {
                "start_at": datetime(2026, 12, 16, 12, 0, 0, 500_000, tzinfo=UTC),
                "recurrence": ["RDATE:20261223T120000Z"],
            },
            "2026-12-16T09:00:00.500-03:00",
        ),
        ({}, "0001-01-01T00:00:00+14:00"),
        ({}, "9999-12-31T23:59:59-12:00"),
        ({"all_day": True}, "9999-12-31T12:00:00-03:00"),
    ],
)
async def test_a_date_that_is_not_in_the_series_is_a_409(
    fields: dict[str, object], occurrence_start: str
) -> None:
    db = _db(_series(**fields))
    res = await _move(db, {**_MOVE, "occurrence_start": occurrence_start})
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "occurrence_not_found"
    _assert_nothing_saved(db)


async def test_moving_the_same_date_twice_is_a_409() -> None:
    series = _series()
    assert (await _move(_db(series), _MOVE)).status_code == 200
    db = _db(series)
    assert (await _move(db, _MOVE)).status_code == 409
    _assert_nothing_saved(db)


async def test_the_only_date_left_leaves_the_series_without_dates() -> None:
    series = _series(recurrence=["RRULE:FREQ=WEEKLY;COUNT=1"])
    res = await _move(_db(series), {**_MOVE, "occurrence_start": "2026-12-16T09:00:00-03:00"})
    assert res.status_code == 200
    assert _days(res.json()["series"]) == []


async def test_missing_is_the_usual_404_and_google_is_read_only() -> None:
    res = await _move(_db(None), _MOVE)
    assert (res.status_code, res.json()) == (404, {"detail": "evento no encontrado"})
    db = _db(_series(source=EventSource.GOOGLE))
    res = await _move(db, _MOVE)
    assert (res.status_code, res.json()["detail"]["code"]) == (409, "event_read_only")
    _assert_nothing_saved(db)


@pytest.mark.parametrize(
    "lines",
    [
        [_RULE, *["EXDATE:20200101T000000Z"] * 399],
        # 24.990 caracteres: entra lo que hay, pero no una línea más.
        [_RULE, *["EXDATE:" + ",".join(["20200101T000000Z"] * 29)] * 50, "EXDATE:20200101T000000Z"],
    ],
    ids=["lineas", "texto"],
)
async def test_a_series_at_the_limit_is_a_422(lines: list[str]) -> None:
    db = _db(_series(recurrence=lines))
    res = await _move(db, _MOVE)
    assert res.status_code == 422
    assert res.json() == {"detail": "recurrence es demasiado larga."}
    _assert_nothing_saved(db)


@pytest.mark.parametrize(
    "change",
    [
        {"occurrence_start": "2026-12-23T09:00:00"},
        {"start_at": "2026-12-24T11:30:00"},
        {"start_at": None},
        {"duration_min": 0},
        {"title": "Otro"},
    ],
)
async def test_an_invalid_body_does_not_reach_the_database(change: dict[str, object]) -> None:
    db = _db(_series())
    assert (await _move(db, {**_MOVE, **change})).status_code == 422
    db.execute.assert_not_awaited()


async def test_it_shares_the_limit_of_the_calendar() -> None:
    store = InMemoryTokenStore()
    for _ in range(get_settings().events_max_requests):
        assert (await _move(_db(None), _MOVE, store)).status_code == 404
    db = _db(None)
    assert (await _move(db, _MOVE, store)).status_code == 429
    db.execute.assert_not_awaited()
