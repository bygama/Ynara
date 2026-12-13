"""Tasks de Celery de Google Calendar (ADR-041 D5): un usuario y el fan-out del beat."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import EventSource, GoogleCalendarLinkStatus
from app.models.calendar_event import CalendarEvent
from app.models.google_calendar_link import GoogleCalendarLink
from app.models.user import User
from app.services.google_calendar import GoogleCalendarService
from app.workers.celery_app import celery_app
from app.workflows import google_calendar_sync
from tests.google_fakes import FakeGoogle, google_settings, patch_settings, timed_event

pytestmark = pytest.mark.integration


async def _connected_user(session: AsyncSession, google: FakeGoogle) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await GoogleCalendarService(session, user.id, google.client()).connect("codigo")
    return user


async def test_sync_user_task_body_imports_events(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    patch_settings(monkeypatch, google_settings())
    google = FakeGoogle()
    user = await _connected_user(db_session, google)
    start = datetime.now(UTC) + timedelta(hours=5)
    google.set_events([timed_event("a", "Uno", start, start + timedelta(hours=1))])

    ok = await google_calendar_sync._async_sync_user(
        user.id, session=db_session, client=google.client(), settings=google_settings()
    )

    assert ok is True
    rows = (
        (await db_session.execute(select(CalendarEvent).where(CalendarEvent.user_id == user.id)))
        .scalars()
        .all()
    )
    assert [(r.source, r.external_id) for r in rows] == [(EventSource.GOOGLE, "a")]


async def test_sync_user_task_without_connection_is_a_noop(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    patch_settings(monkeypatch, google_settings())
    user = User()
    db_session.add(user)
    await db_session.flush()
    ok = await google_calendar_sync._async_sync_user(
        user.id, session=db_session, client=FakeGoogle().client(), settings=google_settings()
    )
    assert ok is False


async def test_fanout_lists_connected_and_error_links_but_not_revoked(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    patch_settings(monkeypatch, google_settings())
    google = FakeGoogle()
    users = {
        status: await _connected_user(db_session, google)
        for status in (
            GoogleCalendarLinkStatus.CONNECTED,
            GoogleCalendarLinkStatus.ERROR,
            GoogleCalendarLinkStatus.REVOKED,
        )
    }
    for status, user in users.items():
        link = await db_session.get(GoogleCalendarLink, user.id)
        assert link is not None
        link.status = status
    await db_session.flush()

    ids = await google_calendar_sync._connected_user_ids(db_session)
    assert users[GoogleCalendarLinkStatus.CONNECTED].id in ids
    assert users[GoogleCalendarLinkStatus.ERROR].id in ids  # el beat la reintenta
    assert users[GoogleCalendarLinkStatus.REVOKED].id not in ids


def test_beat_runs_every_30_minutes() -> None:
    entry = celery_app.conf.beat_schedule["sync-google-calendars-every-30-minutes"]
    assert entry["task"] == "workflows.sync_google_calendars"
    assert entry["schedule"] == timedelta(minutes=30)


def test_fanout_does_nothing_when_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    unavailable = google_settings().model_copy(update={"google_client_id": ""})
    patch_settings(monkeypatch, unavailable)
    calls: list[object] = []
    monkeypatch.setattr(
        google_calendar_sync.sync_google_calendar, "apply_async", lambda *a, **k: calls.append(a)
    )
    google_calendar_sync.sync_google_calendars.run()
    assert calls == []
