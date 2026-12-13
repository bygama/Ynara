"""Cliente HTTP de Google Calendar (ADR-041 D1/D3) con Google simulado (sin red, sin DB)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.integrations.google_calendar import (
    CALENDAR_SCOPE,
    MAX_EVENTS,
    GoogleInvalidCodeError,
    GoogleInvalidGrantError,
    GoogleRejectedError,
    GoogleUnavailableError,
)
from tests.google_fakes import ACCESS_TOKEN, CLIENT_ID, CLIENT_SECRET, REFRESH_TOKEN, FakeGoogle

_NOW = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


async def test_exchange_code_sends_postmessage_and_returns_tokens() -> None:
    google = FakeGoogle()
    grant = await google.client().exchange_code("codigo-sintetico")
    assert grant.refresh_token == REFRESH_TOKEN
    assert grant.access_token == ACCESS_TOKEN
    assert CALENDAR_SCOPE in grant.scopes
    _, url, form = google.calls_to("/token")[0]
    assert url == "https://oauth2.googleapis.com/token"
    assert form["redirect_uri"] == "postmessage"
    assert form["grant_type"] == "authorization_code"
    assert form["client_id"] == CLIENT_ID
    assert form["client_secret"] == CLIENT_SECRET


async def test_exchange_code_without_refresh_token() -> None:
    google = FakeGoogle()
    del google.token_body["refresh_token"]
    grant = await google.client().exchange_code("c")
    assert grant.refresh_token is None


async def test_exchange_invalid_grant_is_invalid_code() -> None:
    google = FakeGoogle()
    google.token_status = 400
    google.token_body = {"error": "invalid_grant"}
    with pytest.raises(GoogleInvalidCodeError):
        await google.client().exchange_code("c")


@pytest.mark.parametrize(
    ("status", "error"),
    [(500, GoogleUnavailableError), (429, GoogleUnavailableError), (401, GoogleRejectedError)],
)
async def test_exchange_failures_map_to_codes(status: int, error: type[Exception]) -> None:
    google = FakeGoogle()
    google.token_status = status
    google.token_body = {"error": "invalid_client"}
    with pytest.raises(error):
        await google.client().exchange_code("c")


async def test_transport_error_is_unavailable() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timeout", request=request)

    google = FakeGoogle()
    client = google.client()
    client._http = httpx.AsyncClient(transport=httpx.MockTransport(boom))
    with pytest.raises(GoogleUnavailableError):
        await client.refresh_access_token("r")


async def test_refresh_invalid_grant_is_revoked_code() -> None:
    google = FakeGoogle()
    google.refresh_status = 400
    google.refresh_body = {"error": "invalid_grant", "error_description": "Token revoked"}
    with pytest.raises(GoogleInvalidGrantError) as info:
        await google.client().refresh_access_token("r")
    assert str(info.value) == "invalid_grant"  # solo el código, nada del texto de Google


async def test_revoke_is_best_effort() -> None:
    google = FakeGoogle()
    assert await google.client().revoke("t") is True
    google.revoke_status = 500
    assert await google.client().revoke("t") is False


async def test_list_events_params_and_fields() -> None:
    google = FakeGoogle()
    google.set_events([{"id": "a"}])
    items, truncated, calendar_tz = await google.client().list_events(
        ACCESS_TOKEN, time_min=_NOW - timedelta(days=7), time_max=_NOW + timedelta(days=90)
    )
    assert items == [{"id": "a"}] and truncated is False
    assert calendar_tz == "America/Argentina/Buenos_Aires"
    _, url, params = google.calls_to("/events")[0]
    assert url.endswith("/calendars/primary/events")
    assert params["singleEvents"] == "true"
    assert params["orderBy"] == "startTime"
    assert params["fields"] == "nextPageToken,timeZone,items(id,status,summary,start,end)"
    assert params["timeMin"] == (_NOW - timedelta(days=7)).isoformat()
    assert params["timeMax"] == (_NOW + timedelta(days=90)).isoformat()


async def test_list_events_pages_and_caps_at_2500() -> None:
    google = FakeGoogle()
    google.event_pages = [
        {"items": [{"id": f"p0-{i}"} for i in range(2000)]},
        {"items": [{"id": f"p1-{i}"} for i in range(2000)]},
    ]
    items, truncated, _tz = await google.client().list_events(
        ACCESS_TOKEN, time_min=_NOW, time_max=_NOW + timedelta(days=1)
    )
    assert len(items) == MAX_EVENTS
    assert truncated is True


async def test_list_events_401_is_invalid_grant() -> None:
    google = FakeGoogle()
    google.events_status = 401
    with pytest.raises(GoogleInvalidGrantError):
        await google.client().list_events(ACCESS_TOKEN, time_min=_NOW, time_max=_NOW)


@pytest.mark.parametrize(
    "reason", ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "accessNotConfigured"]
)
async def test_transient_403_reasons_are_unavailable(reason: str) -> None:
    google = FakeGoogle()
    google.events_status = 403
    google.events_error_body = {"error": {"code": 403, "errors": [{"reason": reason}]}}
    with pytest.raises(GoogleUnavailableError):
        await google.client().list_events(ACCESS_TOKEN, time_min=_NOW, time_max=_NOW)


async def test_other_403_is_rejected() -> None:
    google = FakeGoogle()
    google.events_status = 403
    google.events_error_body = {"error": {"code": 403, "errors": [{"reason": "forbidden"}]}}
    with pytest.raises(GoogleRejectedError):
        await google.client().list_events(ACCESS_TOKEN, time_min=_NOW, time_max=_NOW)
