"""El tope de series que se expanden al buscar en la agenda, sin DB (UNIT)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

from app.core.recurrence import MAX_SERIES_COST
from app.enums import EventSource, EventStatus
from app.models.calendar_event import CalendarEvent
from app.services.calendar import CalendarEventStore

_NOW = datetime(2026, 12, 30, tzinfo=UTC)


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


async def test_the_search_stops_at_the_cost_of_the_account() -> None:
    skips = ["EXDATE:" + ",".join(["20200101T000000Z"] * 29)] * 49
    fit = MAX_SERIES_COST // sum(map(len, skips))
    rows = [_series("Corta"), *(_series(f"Larga {n}", *skips) for n in range(fit + 5))]
    session = MagicMock()
    session.execute = AsyncMock(
        side_effect=[MagicMock(scalars=lambda: []), MagicMock(scalars=lambda: rows)]
    )

    found = await CalendarEventStore(session, uuid.uuid4()).list_events(
        _NOW, _NOW + timedelta(days=1)
    )

    assert [e["title"] for e in found] == ["Corta", *(f"Larga {n}" for n in range(fit))]
    assert found[0]["start_at"] == "2026-12-30T00:00:00Z"
