"""Google simulado para los tests de Google Calendar (ADR-041): ``httpx.MockTransport``.

Sin red y con datos sintéticos. ``FakeGoogle`` responde las cuatro llamadas del cliente real
(``GoogleCalendarClient``), que se arma sobre su transporte: así los tests ejercitan el
cliente de verdad, no un doble de él.
"""

from __future__ import annotations

import base64
from collections.abc import Callable
from datetime import datetime
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from pydantic import SecretStr

from app.core.config import Settings, get_settings
from app.integrations.google_calendar import CALENDAR_SCOPE, GoogleCalendarClient

REFRESH_TOKEN = "refresh-token-sintetico"
ACCESS_TOKEN = "access-token-sintetico"
CLIENT_ID = "cliente-sintetico.apps.googleusercontent.com"
CLIENT_SECRET = "secreto-sintetico"
MASTER_KEY = base64.b64encode(bytes(range(32))).decode("ascii")


class FakeGoogle:
    """Estado y respuestas de Google; ``calls`` registra (método, url, form/params)."""

    def __init__(self) -> None:
        self.token_status = 200
        self.token_body: dict[str, Any] = {
            "access_token": ACCESS_TOKEN,
            "refresh_token": REFRESH_TOKEN,
            "scope": f"openid {CALENDAR_SCOPE}",
        }
        self.refresh_status = 200
        self.refresh_body: dict[str, Any] = {"access_token": ACCESS_TOKEN}
        self.events_status = 200
        self.events_error_body: dict[str, Any] = {}
        self.event_pages: list[dict[str, Any]] = [{"items": []}]
        self.revoke_status = 200
        # Huso del calendario de Google (``timeZone`` de events.list).
        self.calendar_time_zone: str | None = "America/Argentina/Buenos_Aires"
        # Se llama en cada pedido (los tests miran el estado de la sesión durante la red).
        self.on_request: Callable[[], None] | None = None
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    def set_events(self, items: list[dict[str, Any]]) -> None:
        self.event_pages = [{"items": items}]

    def calls_to(self, fragment: str) -> list[tuple[str, str, dict[str, Any]]]:
        return [c for c in self.calls if fragment in c[1]]

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if self.on_request is not None:
            self.on_request()
        if request.method == "POST":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
        else:
            form = dict(request.url.params)
        self.calls.append((request.method, url.split("?")[0], form))
        if url.startswith("https://oauth2.googleapis.com/token"):
            if form.get("grant_type") == "authorization_code":
                return httpx.Response(self.token_status, json=self.token_body)
            return httpx.Response(self.refresh_status, json=self.refresh_body)
        if url.startswith("https://oauth2.googleapis.com/revoke"):
            return httpx.Response(self.revoke_status, json={})
        if "/calendars/primary/events" in url:
            page_token = form.get("pageToken")
            index = int(page_token) if page_token else 0
            body = dict(self.event_pages[index])
            if self.calendar_time_zone:
                body["timeZone"] = self.calendar_time_zone
            if index + 1 < len(self.event_pages):
                body["nextPageToken"] = str(index + 1)
            if self.events_status != 200:
                return httpx.Response(self.events_status, json=self.events_error_body)
            return httpx.Response(200, json=body)
        return httpx.Response(404)

    def client(self) -> GoogleCalendarClient:
        http = httpx.AsyncClient(transport=httpx.MockTransport(self.handler))
        return GoogleCalendarClient(http, client_id=CLIENT_ID, client_secret=CLIENT_SECRET)


def timed_event(
    event_id: str,
    summary: str | None,
    start: datetime,
    end: datetime,
    *,
    time_zone: str | None = None,
    status: str = "confirmed",
) -> dict[str, Any]:
    start_part: dict[str, Any] = {"dateTime": start.isoformat()}
    if time_zone:
        start_part["timeZone"] = time_zone
    item: dict[str, Any] = {
        "id": event_id,
        "status": status,
        "start": start_part,
        "end": {"dateTime": end.isoformat()},
    }
    if summary is not None:
        item["summary"] = summary
    return item


def all_day_event(event_id: str, summary: str, start: str, end: str) -> dict[str, Any]:
    return {
        "id": event_id,
        "status": "confirmed",
        "summary": summary,
        "start": {"date": start},
        "end": {"date": end},
    }


def google_settings() -> Settings:
    """``Settings`` con Client ID, secreto y master key de memoria sintéticos."""
    return get_settings().model_copy(
        update={
            "google_client_id": CLIENT_ID,
            "google_client_secret": SecretStr(CLIENT_SECRET),
            "memory_encryption_master_key": MASTER_KEY,
        }
    )


def patch_settings(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    """Parchea ``get_settings`` en los módulos que lo consultan para la integración."""
    for target in (
        "app.core.crypto.get_settings",
        "app.api.v1.google_calendar.get_settings",
        "app.core.ratelimit.get_settings",
        "app.workflows.google_calendar_sync.get_settings",
        "app.api.v1.users.get_settings",
    ):
        monkeypatch.setattr(target, lambda s=settings: s)
