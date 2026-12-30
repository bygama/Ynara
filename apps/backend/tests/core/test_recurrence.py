"""Tests de ``app/core/recurrence.py``: reglas acotadas y en hora local."""

from __future__ import annotations

from datetime import UTC, datetime
from time import perf_counter
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

import pytest

from app.core import recurrence
from app.core.recurrence import (
    MAX_SERIES_COST,
    clean_rrule,
    event_starts,
    events_starts,
    next_occurrence,
    occurrences_between,
)

_BA = "America/Argentina/Buenos_Aires"
_MADRID = "Europe/Madrid"


def _at(value: str, tz: str = _BA) -> datetime:
    return datetime.fromisoformat(value).replace(tzinfo=ZoneInfo(tz))


@pytest.mark.parametrize(
    ("rule", "clean"),
    [
        ("RRULE:FREQ=DAILY", "RRULE:FREQ=DAILY"),
        ("freq=weekly;byday=mo,we;", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE"),
        ("FREQ=MONTHLY;BYMONTHDAY=-1", "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1"),
        ("FREQ=MONTHLY;BYDAY=1MO", "RRULE:FREQ=MONTHLY;BYDAY=1MO"),
        ("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29", "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29"),
    ],
)
def test_clean_rrule_normalizes(rule: str, clean: str) -> None:
    assert clean_rrule(rule) == clean


@pytest.mark.parametrize(
    "rule",
    [
        "",
        "DAILY",
        "INTERVAL=2",
        "FREQ=HOURLY",
        "FREQ=MINUTELY",
        "FREQ=DAILY;COUNT=3",
        "FREQ=DAILY;INTERVAL=0",
        "FREQ=DAILY;FREQ=WEEKLY",
        "FREQ=DAILY;BYDAY=XX",
        "FREQ=DAILY;BYHOUR=9,10",
        "FREQ=DAILY;UNTIL=20269999",
        "FREQ=DAILY\nEXDATE:20261219",
        "FREQ=WEEKLY;BYMONTHDAY=5",
        "FREQ=WEEKLY;BYDAY=1MO",
        "FREQ=YEARLY;INTERVAL=11",
    ],
)
def test_clean_rrule_rejects_without_the_value(rule: str) -> None:
    with pytest.raises(ValueError, match="recurrence debe ser") as exc:
        clean_rrule(rule)
    assert not rule or rule not in str(exc.value)


@pytest.mark.parametrize(
    ("rule", "start", "expected"),
    [
        ("RRULE:FREQ=DAILY", "2026-12-18T09:00", "2026-12-19T09:00"),
        # Viernes → lunes.
        ("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "2026-12-18T09:00", "2026-12-21T09:00"),
        ("RRULE:FREQ=WEEKLY;INTERVAL=2", "2026-12-18T09:00", "2027-01-01T09:00"),
        # El 31 saltea los meses que no lo tienen.
        ("RRULE:FREQ=MONTHLY", "2027-01-31T09:00", "2027-03-31T09:00"),
        ("RRULE:FREQ=DAILY;UNTIL=20261219", "2026-12-18T21:30", "2026-12-19T21:30"),
        ("RRULE:FREQ=DAILY;UNTIL=20261218", "2026-12-18T09:00", None),
        # En un huso al oeste, el fin de ese día se pasa del año 9999 en UTC.
        ("RRULE:FREQ=DAILY;UNTIL=99991231", "2026-12-18T09:00", "2026-12-19T09:00"),
        ("RRULE:FREQ=MONTHLY;BYDAY=-1FR", "2026-12-18T09:00", "2026-12-25T09:00"),
        ("RRULE:FREQ=MONTHLY;BYMONTHDAY=-1", "2026-12-18T09:00", "2026-12-31T09:00"),
        ("RRULE:FREQ=YEARLY;BYDAY=1MO", "2026-12-18T09:00", "2027-01-04T09:00"),
        ("RRULE:FREQ=YEARLY", "2028-02-29T09:00", "2032-02-29T09:00"),
        # Semanas que empiezan el domingo: el del 20 ya es de la siguiente.
        ("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=SU", "2026-12-18T09:00", "2026-12-27T09:00"),
        ("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU", "2026-12-18T09:00", "2026-12-20T09:00"),
        # No caen nunca.
        ("RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31", "2026-12-18T09:00", None),
        ("RRULE:FREQ=DAILY;INTERVAL=7;BYDAY=MO", "2026-12-18T09:00", None),
        ("RRULE:FREQ=DAILY", "9999-12-31T22:00", None),
    ],
)
def test_next_occurrence(rule: str, start: str, expected: str | None) -> None:
    first = _at(start)
    found = next_occurrence(rule, first, tz=_BA, after=first)
    assert found == (None if expected is None else _at(expected))


def test_next_occurrence_keeps_the_local_time_across_dst() -> None:
    before = _at("2027-03-27T09:00", _MADRID)
    found = next_occurrence("RRULE:FREQ=DAILY", before, tz=_MADRID, after=before)
    assert found == _at("2027-03-28T09:00", _MADRID)
    assert (before.astimezone(UTC).hour, found.astimezone(UTC).hour) == (8, 7)


def test_an_hour_that_does_not_exist_one_night_comes_back_the_next() -> None:
    """Santiago, 6/9/2026: las 00:00 no existen. Con la hora de reloj, no se corre para siempre."""
    zone = "America/Santiago"
    start = datetime(2026, 9, 1)
    skipped = next_occurrence(
        "RRULE:FREQ=DAILY", start, tz=zone, after=_at("2026-09-05T12:00", zone)
    )
    assert skipped == _at("2026-09-06T01:00", zone)
    found = next_occurrence("RRULE:FREQ=DAILY", start, tz=zone, after=skipped)
    assert found == _at("2026-09-07T00:00", zone)


def test_inclusive_keeps_a_start_that_is_on_the_rule() -> None:
    friday = _at("2026-12-18T09:00")
    rule = "RRULE:FREQ=WEEKLY;BYDAY=FR"
    assert next_occurrence(rule, friday, tz=_BA, after=friday, inclusive=True) == friday
    # Con fracción de segundo tampoco se saltea el día.
    at = friday.replace(microsecond=123456)
    assert next_occurrence(rule, at, tz=_BA, after=at, inclusive=True) == friday


_WINDOW = {"from_dt": _at("2026-12-20T08:55"), "to_dt": _at("2026-12-20T09:06")}
_TODAY = _at("2026-12-20T09:00")


@pytest.mark.parametrize(
    ("lines", "start", "found"),
    [
        (["RRULE:FREQ=DAILY"], "2026-12-18T09:00", True),
        # Lejos en el pasado, con intervalo: se llega sin recorrer todas las fechas.
        (["RRULE:FREQ=DAILY;INTERVAL=3"], "2010-01-03T09:00", True),
        (["RRULE:FREQ=DAILY;INTERVAL=3"], "2010-01-02T09:00", False),
        (["RRULE:FREQ=WEEKLY;BYDAY=SU,WE"], "2020-01-01T09:00", True),
        (["RRULE:FREQ=DAILY;COUNT=3"], "2026-12-18T09:00", True),
        (["RRULE:FREQ=DAILY;COUNT=2"], "2026-12-18T09:00", False),
        (["RRULE:FREQ=DAILY", f"EXDATE;TZID={_BA}:20261220T090000"], "2026-12-18T09:00", False),
        (["RRULE:FREQ=DAILY", "EXDATE:20261220T120000Z"], "2026-12-18T09:00", False),
        (["RRULE:FREQ=DAILY", "EXDATE;VALUE=DATE:20261220"], "2026-12-18T09:00", False),
        (["RDATE:20261220T120000Z"], "2026-12-18T09:00", True),
        (["RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0"], "2026-12-18T15:30", True),
        # La de las 9 del 18 es anterior al evento: no existe ni cuenta.
        (["RRULE:FREQ=DAILY;COUNT=2;BYHOUR=9"], "2026-12-18T10:00", True),
        (["RRULE:FREQ=YEARLY;INTERVAL=2;BYMONTH=12"], "2024-12-20T09:00", True),
    ],
)
def test_occurrences_between(lines: list[str], start: str, found: bool) -> None:
    got = occurrences_between(lines, _at(start), tz=_BA, **_WINDOW)
    assert got == ([_TODAY] if found else [])


def test_exdate_on_an_hour_that_happens_twice() -> None:
    zone = "America/New_York"
    lines = ["RRULE:FREQ=DAILY", f"EXDATE;TZID={zone}:20261101T013000"]
    window = {"from_dt": _at("2026-11-01T00:00", zone), "to_dt": _at("2026-11-02T00:00", zone)}
    assert occurrences_between(lines, _at("2026-10-30T01:30", zone), tz=zone, **window) == []


_SANTIAGO = "America/Santiago"


@pytest.mark.parametrize(
    ("start", "zone", "lines", "days"),
    [
        # De día completo (medianoche local): con la hora de la serie y con la fecha sola.
        (
            "2026-12-18T00:00",
            _BA,
            ["RRULE:FREQ=DAILY", f"EXDATE;TZID={_BA}:20261220T000000"],
            ["18", "19", "21"],
        ),
        (
            "2026-12-18T00:00",
            _BA,
            ["RRULE:FREQ=DAILY", "EXDATE;VALUE=DATE:20261220"],
            ["18", "19", "21"],
        ),
        # La medianoche de Buenos Aires en UTC.
        (
            "2026-12-18T00:00",
            _BA,
            ["RRULE:FREQ=DAILY", "EXDATE:20261220T030000Z"],
            ["18", "19", "21"],
        ),
        # La primera fecha también se puede borrar, y dos en líneas distintas.
        (
            "2026-12-18T09:00",
            _BA,
            [
                "RRULE:FREQ=DAILY",
                f"EXDATE;TZID={_BA}:20261218T090000",
                f"EXDATE;TZID={_BA}:20261220T090000",
            ],
            ["19", "21"],
        ),
        # Una borrada cuenta para COUNT: la serie no se estira.
        (
            "2026-12-18T09:00",
            _BA,
            ["RRULE:FREQ=DAILY;COUNT=3", f"EXDATE;TZID={_BA}:20261219T090000"],
            ["18", "20"],
        ),
        # Otra hora no es una fecha de la serie: no borra nada.
        (
            "2026-12-18T09:00",
            _BA,
            ["RRULE:FREQ=DAILY", f"EXDATE;TZID={_BA}:20261220T100000"],
            ["18", "19", "20", "21"],
        ),
    ],
)
def test_deleting_one_date_keeps_the_rest(
    start: str, zone: str, lines: list[str], days: list[str]
) -> None:
    found = event_starts(
        _at(start, zone),
        lines,
        tz=zone,
        from_dt=_at("2026-12-18T00:00", zone),
        to_dt=_at("2026-12-22T00:00", zone),
    )
    assert [at.astimezone(ZoneInfo(zone)).strftime("%d") for at in found] == days


def test_deleting_the_all_day_date_without_midnight() -> None:
    """Santiago, 6/9/2026: ese día empieza a la 1. Se borra igual y el 7 sigue a las 0."""
    window = {
        "from_dt": _at("2026-09-05T00:00", _SANTIAGO),
        "to_dt": _at("2026-09-08T00:00", _SANTIAGO),
    }
    for line in (f"EXDATE;TZID={_SANTIAGO}:20260906T000000", "EXDATE;VALUE=DATE:20260906"):
        found = event_starts(
            _at("2026-09-01T00:00", _SANTIAGO), ["RRULE:FREQ=DAILY", line], tz=_SANTIAGO, **window
        )
        assert found == [
            _at("2026-09-05T00:00", _SANTIAGO),
            _at("2026-09-07T00:00", _SANTIAGO),
        ]


@pytest.mark.parametrize("line", ["EXDATE:ayer", "EXDATE;VALUE=DATE:20261399", "EXDATE:", "??"])
def test_a_broken_exdate_leaves_only_the_first_date(line: str) -> None:
    first = _at("2026-12-20T09:00")
    assert event_starts(first, ["RRULE:FREQ=DAILY", line], tz=_BA, **_WINDOW) == [first]
    later = {"from_dt": _at("2026-12-21T00:00"), "to_dt": _at("2026-12-22T00:00")}
    assert event_starts(first, ["RRULE:FREQ=DAILY", line], tz=_BA, **later) == []


def test_event_starts_falls_back_to_the_first_date() -> None:
    assert event_starts(_TODAY, None, tz=_BA, **_WINDOW) == [_TODAY]
    assert event_starts(_TODAY, ["RRULE:FREQ=HOURLY"], tz=_BA, **_WINDOW) == [_TODAY]
    assert event_starts(_at("2026-12-18T09:00"), ["cualquier cosa"], tz=_BA, **_WINDOW) == []


@pytest.mark.parametrize(
    "line",
    [
        "RRULE:FREQ=DAILY;INTERVAL=0",
        "RRULE:FREQ=MONTHLY;INTERVAL=0",
        "RRULE:FREQ=DAILY;BYDAY=MO;BYSETPOS=2",
        "RRULE:FREQ=DAILY;BYYEARDAY=1;BYMONTHDAY=31",
        "RRULE:FREQ=DAILY;BYMONTH=0",
        "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31",
        "RRULE:FREQ=DAILY;COUNT=999",
        "RRULE:FREQ=DAILY;COUNT=99999999",
        # Más de una vez por día: una ráfaga de avisos.
        "RRULE:FREQ=DAILY;BYMINUTE=0,1,2,3,4,5",
    ],
)
@pytest.mark.parametrize("year", [2, 1999])
def test_no_event_rule_can_hang_the_worker(line: str, year: int) -> None:
    """Cualquiera puede guardar cualquier regla: nunca da error ni recorre de más."""
    start = datetime(year, 1, 1, 12, tzinfo=UTC)
    began = perf_counter()
    assert event_starts(start, [line], tz=_BA, **_WINDOW) in ([], [_TODAY])
    assert perf_counter() - began < 1


def test_the_series_of_one_account_share_a_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cientos de series armadas a propósito no se evalúan todas; un evento suelto sale igual."""
    start, day = _at("2026-06-01T09:00"), _at("2026-06-20T00:00")
    heavy = ["RRULE:FREQ=DAILY", *["EXDATE:" + "20300101T090000," * 30 + "20300101"] * 40]
    evaluated: list[int] = []
    real = recurrence.occurrences_between

    def spy(lines: list[str], *args: object, **kwargs: object) -> list[datetime]:
        evaluated.append(sum(map(len, lines)))
        return real(lines, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(recurrence, "occurrences_between", spy)
    once = (day.replace(hour=15), None, None)
    found = events_starts(
        [*[(start, heavy, _BA)] * 50, once], tz=_BA, from_dt=day, to_dt=day.replace(day=21)
    )

    assert 0 < sum(evaluated) <= MAX_SERIES_COST
    assert found[0] == [day.replace(hour=9)]
    assert found[len(evaluated)] == found[49] == []
    assert found[50] == [once[0]]


def test_counting_from_far_back_also_spends_the_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    """Con ``COUNT`` se cuenta día por día desde el principio: cuesta aunque la regla sea corta."""
    evaluate = MagicMock(return_value=[])
    monkeypatch.setattr(recurrence, "occurrences_between", evaluate)
    day = _at("2026-06-20T00:00")

    def evaluated(start: datetime) -> int:
        evaluate.reset_mock()
        rows = [(start, ["RRULE:FREQ=YEARLY;BYDAY=-1MO;COUNT=999"], _BA)] * 100
        events_starts(rows, tz=_BA, from_dt=day, to_dt=day.replace(day=21))
        return evaluate.call_count

    assert evaluated(day.replace(year=2017)) < 20
    # Las del año en curso entran todas.
    assert evaluated(day.replace(month=1)) == 100
