"""Rangos y días locales del panel admin, y las series que salen de ellos (UNIT, sin DB)."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import asyncpg

from app.models.session import ChatSession
from app.services.admin_metrics import AdminMetricsService
from app.services.admin_range import (
    local_dates,
    local_day,
    range_window,
    start_of_last_days,
)

# 21:47 del 29/12 en Buenos Aires: en UTC ya es 30/12.
_NOW = datetime(2026, 12, 30, 0, 47, tzinfo=UTC)


@pytest.mark.parametrize(
    ("range_id", "first_day", "days"),
    [
        ("7d", date(2026, 12, 23), 7),
        ("30d", date(2026, 11, 30), 30),
        ("90d", date(2026, 10, 1), 90),
    ],
)
def test_day_ranges_start_at_local_midnight(range_id: str, first_day: date, days: int) -> None:
    window = range_window(range_id, _NOW)

    # Medianoche de Buenos Aires = 03:00 UTC.
    start = datetime(first_day.year, first_day.month, first_day.day, 3, tzinfo=UTC)
    assert window.start == start
    assert window.prev_start == start - timedelta(days=days)
    assert window.prev_end == _NOW - timedelta(days=days)
    # El anterior dura lo mismo que lo que va del actual.
    assert window.prev_end - window.prev_start == window.now - window.start

    dates = local_dates(window.start, window.now)
    assert (dates[0], dates[-1], len(dates)) == (first_day, date(2026, 12, 29), days)


def test_24h_is_rolling() -> None:
    window = range_window("24h", _NOW)
    assert window.start == window.prev_end == _NOW - timedelta(hours=24)
    assert window.prev_start == _NOW - timedelta(hours=48)
    assert local_dates(window.start, window.now) == [date(2026, 12, 28), date(2026, 12, 29)]


def test_the_heatmap_has_whole_weeks() -> None:
    assert len(local_dates(start_of_last_days(53 * 7, _NOW), _NOW)) == 53 * 7


def _service(*rows: SimpleNamespace) -> tuple[AdminMetricsService, MagicMock]:
    result = MagicMock()
    result.all.return_value = list(rows)
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    return AdminMetricsService(session), session


async def test_a_series_fills_the_days_without_data() -> None:
    service, _ = _service(SimpleNamespace(day=date(2026, 12, 29), n=2))
    window = range_window("7d", _NOW)

    points = await service._daily_series(
        date_column=ChatSession.started_at, start=window.start, now=window.now
    )

    assert [p.value for p in points] == [0, 0, 0, 0, 0, 0, 2]
    assert points[-1].date == "2026-12-29"


async def test_the_day_is_the_same_expression_everywhere_and_counts_people() -> None:
    """El único parámetro es la fecha de inicio: la zona va escrita en el SQL."""
    service, session = _service()
    await service._active_series(range_window("7d", _NOW))

    [call] = session.execute.await_args_list
    sql = str(call.args[0].compile(dialect=asyncpg.dialect()))
    day = sql.removeprefix("SELECT ").split(" AS day", 1)[0]
    assert "'America/Argentina/Buenos_Aires'" in day
    assert f"GROUP BY {day}" in sql
    assert "distinct" in sql.lower()
    assert "$2" not in sql


def test_the_day_can_be_built_twice_in_a_query() -> None:
    """Con la zona como parámetro, armar la expresión dos veces da ``$1`` y ``$2``: Postgres
    no sabe que valen lo mismo y rechaza el GROUP BY. Reusar el mismo objeto repite ``$1``."""

    def _sql(selected: object, grouped: object) -> str:
        return str(select(selected).group_by(grouped).compile(dialect=asyncpg.dialect()))

    def _with_param() -> object:
        return func.timezone("America/Argentina/Buenos_Aires", ChatSession.started_at)

    same = _with_param()
    assert "$2" not in _sql(same, same)
    assert "$2" in _sql(_with_param(), _with_param())

    column = ChatSession.started_at
    assert "$" not in _sql(local_day(column), local_day(column))
