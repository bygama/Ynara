"""Un evento por id, sin DB (UNIT): traerlo y borrar una sola fecha de una serie."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import httpx
import pytest
from httpx import ASGITransport

from app.core.config import get_settings
from app.core.deps import get_db, get_token_store
from app.core.recurrence import event_starts
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.enums import EventSource, EventStatus
from app.main import app
from app.models.calendar_event import CalendarEvent
from app.schemas.calendar_event import CalendarEventOut


def _db(event: CalendarEvent | None) -> MagicMock:
    result = MagicMock()
    result.scalars.return_value.first.return_value = event
    db = MagicMock()
    db.execute = AsyncMock(return_value=result)
    db.flush, db.refresh, db.commit = AsyncMock(), AsyncMock(), AsyncMock()
    return db


def _event(user_id: uuid.UUID, event_id: uuid.UUID, **fields: object) -> CalendarEvent:
    base: dict[str, object] = {
        "title": "Clase",
        "start_at": datetime(2026, 12, 16, 18, 30, tzinfo=UTC),
        "duration_min": 60,
        "status": EventStatus.CONFIRMED,
        "all_day": False,
        "source": EventSource.YNARA,
    }
    return CalendarEvent(id=event_id, user_id=user_id, **{**base, **fields})


async def _request(
    method: str,
    db: MagicMock,
    user_id: uuid.UUID,
    event_id: object,
    store: InMemoryTokenStore | None = None,
    json: dict[str, object] | None = None,
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store or InMemoryTokenStore()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            token = create_access_token(str(user_id))
            return await client.request(
                method,
                f"/v1/events/{event_id}",
                headers={"Authorization": f"Bearer {token}"},
                json=json,
            )
    finally:
        app.dependency_overrides.clear()


async def _get(
    db: MagicMock, user_id: uuid.UUID, event_id: object, store: InMemoryTokenStore | None = None
) -> httpx.Response:
    return await _request("GET", db, user_id, event_id, store)


@pytest.mark.asyncio
async def test_trae_el_evento_y_busca_solo_entre_los_propios() -> None:
    user_id, event_id = uuid.uuid4(), uuid.uuid4()
    # Uno de Google no se edita, pero se puede leer.
    db = _db(_event(user_id, event_id, source=EventSource.GOOGLE))

    res = await _get(db, user_id, event_id)

    assert res.status_code == 200
    assert (res.json()["id"], res.json()["source"]) == (str(event_id), "google")
    params = db.execute.await_args.args[0].compile().params
    assert set(params.values()) == {event_id, user_id}


@pytest.mark.asyncio
async def test_uno_que_no_esta_404_y_un_id_que_no_es_uuid_422() -> None:
    res = await _get(_db(None), uuid.uuid4(), uuid.uuid4())
    assert (res.status_code, res.json()) == (404, {"detail": "evento no encontrado"})
    assert (await _get(_db(None), uuid.uuid4(), "no-es-un-id")).status_code == 422


@pytest.mark.asyncio
async def test_comparte_el_limite_de_la_agenda_y_no_llega_a_la_base() -> None:
    user_id, store = uuid.uuid4(), InMemoryTokenStore()
    for _ in range(get_settings().events_max_requests):
        assert (await _get(_db(None), user_id, uuid.uuid4(), store)).status_code == 404
    db = _db(None)
    assert (await _get(db, user_id, uuid.uuid4(), store)).status_code == 429
    db.execute.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("all_day", [False, True])
async def test_borrar_una_fecha_es_sumar_un_exdate(all_day: bool) -> None:
    """La serie sigue siendo la misma: ni el inicio ni la regla cambian."""
    user_id, event_id = uuid.uuid4(), uuid.uuid4()
    zone = "America/Argentina/Buenos_Aires"
    start = datetime(2026, 12, 16, 3 if all_day else 12, tzinfo=UTC)
    rule = "RRULE:FREQ=WEEKLY"
    skipped = f"EXDATE;TZID={zone}:20261223T{'00' if all_day else '09'}0000"
    db = _db(
        _event(
            user_id, event_id, start_at=start, all_day=all_day, time_zone=zone, recurrence=[rule]
        )
    )

    res = await _request("PATCH", db, user_id, event_id, json={"recurrence": [rule, skipped]})

    assert res.status_code == 200
    db.commit.assert_awaited_once()
    out = CalendarEventOut.model_validate(res.json(), strict=False)
    assert (out.start_at, out.all_day, out.recurrence) == (start, all_day, [rule, skipped])
    days = [
        at.astimezone(ZoneInfo(zone)).day
        for at in event_starts(
            out.start_at,
            out.recurrence,
            tz=zone,
            from_dt=start,
            to_dt=start + timedelta(days=15),
        )
    ]
    assert days == [16, 30]
