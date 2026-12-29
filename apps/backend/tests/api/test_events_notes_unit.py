"""Notas y enlace de la reunión de un evento, sin DB (UNIT): guardar, limpiar y rechazar."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.deps import get_db, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.enums import EventSource, EventStatus
from app.llm.tools.calendar import AgentCreateEventTool, AgentUpdateEventTool
from app.main import app
from app.models.calendar_event import CalendarEvent
from app.services.calendar import CalendarEventStore

_USER = uuid.uuid4()
_NOTES = "Llevar el TP"
_LINK = "https://meet.example.com/abc"
_NEW = {"title": "Consulta", "start_at": "2026-12-30T15:00:00+00:00", "duration_min": 30}


def _event(source: EventSource = EventSource.YNARA) -> CalendarEvent:
    return CalendarEvent(
        id=uuid.uuid4(),
        user_id=_USER,
        title="Consulta",
        start_at=datetime(2026, 12, 30, 15, tzinfo=UTC),
        duration_min=30,
        status=EventStatus.CONFIRMED,
        all_day=False,
        source=source,
        notes=_NOTES if source == EventSource.YNARA else None,
        meeting_url=_LINK if source == EventSource.YNARA else None,
    )


def _db(event: CalendarEvent | None = None) -> MagicMock:
    """Sesión doble: ``event`` es lo que encuentra; el alta completa lo que pone la DB."""

    async def _refresh(row: CalendarEvent) -> None:
        row.id = row.id or uuid.uuid4()
        row.source = row.source or EventSource.YNARA

    result = MagicMock()
    result.scalars.return_value.first.return_value = event
    db = MagicMock()
    db.execute = AsyncMock(return_value=result)
    db.refresh = AsyncMock(side_effect=_refresh)
    db.flush, db.commit = AsyncMock(), AsyncMock()
    return db


async def _send(method: str, path: str, db: MagicMock, body: dict[str, object]) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: InMemoryTokenStore()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.request(
                method,
                path,
                json=body,
                headers={"Authorization": f"Bearer {create_access_token(str(_USER))}"},
            )
    finally:
        app.dependency_overrides.clear()


async def test_create_saves_them() -> None:
    db = _db()
    res = await _send(
        "POST", "/v1/events", db, {**_NEW, "notes": _NOTES, "meeting_url": f" {_LINK} "}
    )
    assert res.status_code == 201
    [saved] = db.add.call_args.args
    assert (saved.notes, saved.meeting_url) == (_NOTES, _LINK)
    assert (res.json()["notes"], res.json()["meeting_url"]) == (_NOTES, _LINK)
    db.commit.assert_awaited_once()


async def test_patch_sets_and_null_clears_only_what_is_sent() -> None:
    event = _event()
    path = f"/v1/events/{event.id}"
    res = await _send("PATCH", path, _db(event), {"meeting_url": None})
    assert (res.status_code, event.notes, event.meeting_url) == (200, _NOTES, None)
    res = await _send("PATCH", path, _db(event), {"notes": "Otra", "meeting_url": _LINK})
    assert (res.status_code, event.notes, event.meeting_url) == (200, "Otra", _LINK)


async def test_a_google_event_stays_read_only() -> None:
    event = _event(EventSource.GOOGLE)
    db = _db(event)
    res = await _send("PATCH", f"/v1/events/{event.id}", db, {"notes": _NOTES})
    assert (res.status_code, res.json()["detail"]["code"]) == (409, "event_read_only")
    assert event.notes is None
    db.commit.assert_not_awaited()


@pytest.mark.parametrize("link", ["javascript:alert(1)", "ftp://privado.example.com", ""])
async def test_a_link_that_is_not_http_422_before_the_db(link: str) -> None:
    for method, path, body in (
        ("POST", "/v1/events", _NEW),
        ("PATCH", f"/v1/events/{uuid.uuid4()}", {}),
    ):
        db = _db(_event())
        res = await _send(method, path, db, {**body, "meeting_url": link})
        assert res.status_code == 422
        if link:
            assert link not in res.text
        db.execute.assert_not_awaited()
        db.add.assert_not_called()


async def test_the_chat_edits_the_event_without_seeing_or_losing_them() -> None:
    event = _event()
    result = await AgentUpdateEventTool(CalendarEventStore(_db(event), _USER)).execute(
        {"event_id": str(event.id), "title": "Consulta con la cátedra"}
    )
    assert result["changed"] is True
    assert "notes" not in result and "meeting_url" not in result
    assert (event.title, event.notes, event.meeting_url) == (
        "Consulta con la cátedra",
        _NOTES,
        _LINK,
    )


async def test_the_chat_creates_events_without_them() -> None:
    db = _db()
    result = await AgentCreateEventTool(CalendarEventStore(db, _USER)).execute(
        {"title": "Consulta", "start_at": "2026-12-30T15:00:00+00:00"}
    )
    [saved] = db.add.call_args.args
    assert (saved.notes, saved.meeting_url) == (None, None)
    assert "notes" not in result and "meeting_url" not in result
