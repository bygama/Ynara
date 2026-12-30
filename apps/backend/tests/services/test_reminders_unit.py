"""Las series de recordatorios que se evalúan dentro de la API, sin DB (UNIT)."""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql

from app.enums import ReminderStatus
from app.models.reminder import Reminder
from app.services import reminders
from app.services.reminders import ReminderStore, move_series_to_zone

_START = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
_BA = "America/Argentina/Buenos_Aires"


def _series() -> Reminder:
    return Reminder(
        id=uuid.uuid4(),
        text="Agua",
        remind_at=_START,
        recurrence="RRULE:FREQ=DAILY",
        recurrence_start=_START.replace(tzinfo=None),
        status=ReminderStatus.PENDING,
    )


@pytest.fixture
def threads(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """En qué hilo se evaluó cada regla."""
    seen: list[int] = []
    real = reminders.next_occurrence

    def spy(*args: Any, **kwargs: Any) -> datetime | None:
        seen.append(threading.get_ident())
        return real(*args, **kwargs)

    monkeypatch.setattr(reminders, "next_occurrence", spy)
    return seen


def _session(*results: list[Reminder]) -> MagicMock:
    session = MagicMock()
    session.execute = AsyncMock(side_effect=[MagicMock(scalars=lambda r=r: r) for r in results])
    session.flush = AsyncMock()
    return session


async def test_the_window_looks_at_a_bounded_number_of_series_off_the_loop(
    monkeypatch: pytest.MonkeyPatch, threads: list[int]
) -> None:
    session = _session([], [_series(), _series()])
    store = ReminderStore(session, uuid.uuid4())
    monkeypatch.setattr(store, "_user_tz", AsyncMock(return_value="UTC"))
    day = _START + timedelta(days=5, hours=-12)

    found = await store.list_window(day, day + timedelta(days=1))

    assert [item["remind_at"] for item in found] == ["2026-12-06T12:00:00Z"] * 2
    assert len(threads) == 2
    assert threading.get_ident() not in threads
    series = (
        session.execute.await_args_list[1]
        .args[0]
        .compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})
    )
    assert " ".join(str(series).split()).endswith(
        "ORDER BY reminders.remind_at DESC, reminders.id LIMIT 100"
    )


async def test_moving_to_another_zone_evaluates_off_the_loop(threads: list[int]) -> None:
    row = _series()
    # Quedó de un cambio anterior: no marca su hora en el huso viejo y se busca en la regla.
    session = _session([row])
    await move_series_to_zone(
        session, uuid.uuid4(), old=_BA, new=_BA, now=_START - timedelta(hours=1)
    )
    assert row.remind_at == datetime(2026, 12, 1, 15, 0, tzinfo=UTC)
    assert threads and threading.get_ident() not in threads
