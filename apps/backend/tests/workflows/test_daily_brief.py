"""Tests del resumen de la mañana (``dispatch_daily_brief``, ADR-042)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.token_store import InMemoryTokenStore
from app.enums import EventStatus, ReminderStatus, TaskStatus
from app.models.calendar_event import CalendarEvent
from app.models.reminder import Reminder
from app.models.task import Task
from app.services.notifications import DeliveryReport
from app.workflows import daily_brief
from app.workflows.daily_brief import (
    _async_dispatch_daily_brief,
    daily_body,
    dispatch_daily_brief,
)
from tests.workflows.push_fakes import FakeNotifier, seed_user, seed_web_subscription

_BA = "America/Argentina/Buenos_Aires"
# 08:35 en Buenos Aires (UTC-3).
_MORNING = datetime(2026, 12, 16, 11, 35, tzinfo=UTC)


class TestTaskWrapper:
    def test_does_not_propagate_if_async_raises(self) -> None:
        with (
            patch(
                "app.workflows.daily_brief._async_dispatch_daily_brief", new_callable=AsyncMock
            ) as mock_async,
            patch("app.workflows.daily_brief.logger.error") as mock_log,
        ):
            mock_async.side_effect = RuntimeError("caido")
            assert dispatch_daily_brief() is None
            mock_log.assert_called_once()


@pytest.mark.parametrize(
    ("events", "reminders", "suggestion", "expected"),
    [
        (2, 1, "Preparate para X", "2 eventos y 1 recordatorio. Ynara sugiere: preparate para X"),
        (1, 0, None, "1 evento."),
        (0, 3, None, "3 recordatorios."),
    ],
)
def test_body(events: int, reminders: int, suggestion: str | None, expected: str) -> None:
    assert daily_body(events, reminders, suggestion) == expected


async def _seed_day(session: AsyncSession, user_id: object) -> None:
    session.add_all(
        [
            CalendarEvent(
                user_id=user_id,
                title="Reunión",
                start_at=_MORNING + timedelta(hours=2),
                duration_min=60,
                status=EventStatus.CONFIRMED,
            ),
            CalendarEvent(
                user_id=user_id,
                title="Cancelada",
                start_at=_MORNING + timedelta(hours=3),
                duration_min=60,
                status=EventStatus.CANCELLED,
            ),
            # Mañana (en Buenos Aires) no cuenta.
            CalendarEvent(
                user_id=user_id,
                title="Mañana",
                start_at=_MORNING + timedelta(hours=16),
                duration_min=60,
                status=EventStatus.CONFIRMED,
            ),
            Reminder(
                user_id=user_id,
                text="Pagar la luz",
                remind_at=_MORNING + timedelta(hours=5),
                status=ReminderStatus.PENDING,
            ),
            Task(
                user_id=user_id,
                title="el informe",
                status=TaskStatus.PENDING,
                scheduled_at=_MORNING + timedelta(hours=4),
            ),
        ]
    )
    await session.flush()


@pytest.mark.integration
async def test_sends_once_a_day_with_counts_and_a_suggestion(db_session: AsyncSession) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    endpoint = await seed_web_subscription(db_session, user.id)
    await _seed_day(db_session, user.id)

    store = InMemoryTokenStore()
    notifier = FakeNotifier()
    sent = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=notifier, store=store
    )
    again = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING + timedelta(minutes=5), notifier=notifier, store=store
    )

    assert (sent, again) == (1, 0)
    [(targets, message)] = notifier.calls
    assert [t.endpoint for t in targets] == [endpoint]
    assert message.title == "Tu día"
    assert message.url == "/hoy"
    assert message.tag == "daily:2026-12-16"
    assert message.body == "1 evento y 1 recordatorio. Ynara sugiere: preparate para el informe"


@pytest.mark.integration
@pytest.mark.parametrize(
    "now",
    [
        _MORNING - timedelta(minutes=10),  # 08:25: todavía no
        _MORNING + timedelta(hours=2),  # 10:35: ya pasó la ventana
    ],
)
async def test_outside_the_morning_window_nothing_is_sent(
    db_session: AsyncSession, now: datetime
) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    await seed_web_subscription(db_session, user.id)
    await _seed_day(db_session, user.id)

    notifier = FakeNotifier()
    sent = await _async_dispatch_daily_brief(
        session=db_session, now=now, notifier=notifier, store=InMemoryTokenStore()
    )
    assert sent == 0
    assert notifier.calls == []


@pytest.mark.integration
async def test_an_empty_day_or_notify_daily_off_sends_nothing(db_session: AsyncSession) -> None:
    empty = await seed_user(db_session, time_zone=_BA, preferences={"interested_modes": ["vida"]})
    await seed_web_subscription(db_session, empty.id)
    muted = await seed_user(db_session, time_zone=_BA, preferences={"notify_daily": False})
    await seed_web_subscription(db_session, muted.id)
    await _seed_day(db_session, muted.id)

    store = InMemoryTokenStore()
    notifier = FakeNotifier()
    sent = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=notifier, store=store
    )
    assert sent == 0
    assert notifier.calls == []
    # El día vacío no gasta la marca: si agenda algo antes de las 10, el resumen sale.
    assert not await store.has_flag(f"push:daily:{empty.id}:2026-12-16")


def _daily_key(user_id: object) -> str:
    return f"push:daily:{user_id}:2026-12-16"


@pytest.mark.integration
async def test_a_failed_send_releases_the_mark_and_the_next_run_retries(
    db_session: AsyncSession,
) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    await seed_web_subscription(db_session, user.id)
    await _seed_day(db_session, user.id)
    store = InMemoryTokenStore()

    def _boom(targets: object) -> DeliveryReport:
        raise RuntimeError("se cayó la red")

    failed = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=FakeNotifier(_boom), store=store
    )
    assert not await store.has_flag(_daily_key(user.id))
    notifier = FakeNotifier()
    retried = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING + timedelta(minutes=5), notifier=notifier, store=store
    )

    assert (failed, retried) == (0, 1)
    assert await store.has_flag(_daily_key(user.id))


@pytest.mark.integration
async def test_only_transient_failures_release_the_mark(db_session: AsyncSession) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    await seed_web_subscription(db_session, user.id)
    await _seed_day(db_session, user.id)
    store = InMemoryTokenStore()

    transient = FakeNotifier(lambda targets: DeliveryReport(retry=len(targets)))
    await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=transient, store=store
    )

    assert not await store.has_flag(_daily_key(user.id))


@pytest.mark.integration
async def test_a_failing_suggestion_releases_the_mark(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    await seed_web_subscription(db_session, user.id)
    await _seed_day(db_session, user.id)
    store = InMemoryTokenStore()
    monkeypatch.setattr(
        daily_brief, "build_suggestions", AsyncMock(side_effect=RuntimeError("falló Hoy"))
    )

    notifier = FakeNotifier()
    sent = await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=notifier, store=store
    )

    assert sent == 0
    assert notifier.calls == []
    assert not await store.has_flag(_daily_key(user.id))


@pytest.mark.integration
async def test_a_repeating_event_counts_on_each_day(db_session: AsyncSession) -> None:
    user = await seed_user(db_session, time_zone=_BA)
    await seed_web_subscription(db_session, user.id)
    for rule, days_ago in (("RRULE:FREQ=DAILY", 9), ("RRULE:FREQ=WEEKLY", 1)):
        db_session.add(
            CalendarEvent(
                user_id=user.id,
                title="Gimnasio",
                start_at=_MORNING + timedelta(hours=2) - timedelta(days=days_ago),
                duration_min=60,
                status=EventStatus.CONFIRMED,
                time_zone=_BA,
                recurrence=[rule],
            )
        )
    await db_session.flush()

    notifier = FakeNotifier()
    await _async_dispatch_daily_brief(
        session=db_session, now=_MORNING, notifier=notifier, store=InMemoryTokenStore()
    )
    assert notifier.messages[0].body.startswith("1 evento.")
