"""``/v1/integrations/google-calendar`` y la importación de solo lectura (ADR-041).

Integración (DB de tests vía ``db_session``) con Google simulado por ``httpx.MockTransport``
(``tests/google_fakes.py``): el cliente real corre contra respuestas de mentira, sin red.
Datos sintéticos. El ``user_id`` sale siempre del JWT.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import decrypt_for_user, decrypt_google_token, encrypt_google_token
from app.core.deps import get_db, get_embedder, get_google_calendar_client, get_reranker
from app.core.security import create_access_token
from app.enums import EventSource, EventStatus, GoogleCalendarLinkStatus
from app.integrations.google_calendar import CALENDAR_SCOPE
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.llm.tools.calendar import AgentDeleteEventTool, AgentUpdateEventTool
from app.main import app
from app.models.calendar_event import CalendarEvent
from app.models.google_calendar_link import GoogleCalendarLink
from app.models.user import User
from app.services.calendar import CalendarEventStore
from app.services.google_calendar import GoogleCalendarService
from tests.google_fakes import (
    ACCESS_TOKEN,
    REFRESH_TOKEN,
    FakeGoogle,
    all_day_event,
    google_settings,
    patch_settings,
    timed_event,
)

pytestmark = pytest.mark.integration

_URL = "/v1/integrations/google-calendar"


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def _seed_user(
    session: AsyncSession, *, time_zone: str = "America/Argentina/Buenos_Aires"
) -> User:
    user = User(time_zone=time_zone)
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


@pytest.fixture
def google(monkeypatch: pytest.MonkeyPatch) -> FakeGoogle:
    patch_settings(monkeypatch, google_settings())
    return FakeGoogle()


async def _client(db_session: AsyncSession, google: FakeGoogle | None) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_embedder] = lambda: FakeEmbeddingClient()
    app.dependency_overrides[get_reranker] = lambda: FakeReranker()
    app.dependency_overrides[get_google_calendar_client] = lambda: (
        google.client() if google is not None else None
    )
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture(autouse=True)
def _clear_overrides() -> Any:
    yield
    app.dependency_overrides.clear()


def _soon(hours: int) -> datetime:
    return datetime.now(UTC).replace(microsecond=0) + timedelta(hours=hours)


async def _google_events(session: AsyncSession, user_id: uuid.UUID) -> list[CalendarEvent]:
    rows = await session.execute(
        select(CalendarEvent)
        .where(CalendarEvent.user_id == user_id, CalendarEvent.source == EventSource.GOOGLE)
        .order_by(CalendarEvent.start_at)
    )
    return list(rows.scalars().all())


async def _connect(client: httpx.AsyncClient, user: User) -> httpx.Response:
    return await client.post(_URL, json={"code": "codigo"}, headers=_bearer(user.id))


# ---------------------------------------------------------------------------
# Estado y disponibilidad
# ---------------------------------------------------------------------------


async def test_status_requires_auth(db_session: AsyncSession, google: FakeGoogle) -> None:
    async with await _client(db_session, google) as client:
        assert (await client.get(_URL)).status_code == 401


async def test_status_without_connection(db_session: AsyncSession, google: FakeGoogle) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await client.get(_URL, headers=_bearer(user.id))
    assert resp.status_code == 200
    assert resp.json() == {
        "available": True,
        "connected": False,
        "status": None,
        "last_synced_at": None,
        "imported_count": 0,
    }


async def test_not_available_without_secret(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from pydantic import SecretStr

    off = google_settings().model_copy(update={"google_client_secret": SecretStr("")})
    patch_settings(monkeypatch, off)
    user = await _seed_user(db_session)
    async with await _client(db_session, None) as client:
        status_resp = await client.get(_URL, headers=_bearer(user.id))
        connect = await client.post(_URL, json={"code": "x"}, headers=_bearer(user.id))
        sync = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    assert status_resp.status_code == 200
    assert status_resp.json()["available"] is False
    assert connect.status_code == 404
    assert sync.status_code == 404


# ---------------------------------------------------------------------------
# Conectar
# ---------------------------------------------------------------------------


async def test_connect_happy_path_stores_encrypted_token_and_imports(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    start = _soon(24)
    google.set_events(
        [
            timed_event("g1", "Reunión", start, start + timedelta(minutes=45), time_zone="UTC"),
            all_day_event("g2", "Feriado", "2026-12-25", "2026-12-26"),
        ]
    )
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)

    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is True and body["connected"] is True
    assert body["status"] == "connected"
    assert body["imported_count"] == 2
    assert body["last_synced_at"] is not None

    link = await db_session.get(GoogleCalendarLink, user.id)
    assert link is not None
    assert REFRESH_TOKEN.encode() not in link.refresh_token_enc  # cifrado
    assert decrypt_google_token(user.id, link.refresh_token_enc) == REFRESH_TOKEN
    assert link.status == GoogleCalendarLinkStatus.CONNECTED
    # Un canje y un refresh: el access token no se guarda, se pide en cada sync.
    assert len(google.calls_to("/token")) == 2


async def test_connect_response_never_contains_token(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert REFRESH_TOKEN not in resp.text and ACCESS_TOKEN not in resp.text


async def test_connect_scope_missing_stores_nothing(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    google.token_body["scope"] = "openid email"
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "calendar_scope_missing"
    assert await db_session.get(GoogleCalendarLink, user.id) is None
    assert google.calls_to("/revoke")  # lo recibido se revoca, best-effort


async def test_connect_without_refresh_token_is_400_and_revokes_access(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    del google.token_body["refresh_token"]
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "no_refresh_token"
    assert await db_session.get(GoogleCalendarLink, user.id) is None
    revoked = google.calls_to("/revoke")
    assert revoked and revoked[0][2]["token"] == ACCESS_TOKEN


async def test_connect_invalid_code_is_400(db_session: AsyncSession, google: FakeGoogle) -> None:
    user = await _seed_user(db_session)
    google.token_status = 400
    google.token_body = {"error": "invalid_grant"}
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "invalid_code"
    assert await db_session.get(GoogleCalendarLink, user.id) is None


async def test_connect_google_down_is_502(db_session: AsyncSession, google: FakeGoogle) -> None:
    user = await _seed_user(db_session)
    google.token_status = 503
    google.token_body = {}
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert resp.status_code == 502
    assert await db_session.get(GoogleCalendarLink, user.id) is None


async def test_connect_inline_sync_timeout_leaves_it_to_celery(
    db_session: AsyncSession, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.api.v1.google_calendar as module

    queued: list[str] = []
    monkeypatch.setattr(module, "INLINE_SYNC_TIMEOUT_S", 0.05)
    monkeypatch.setattr(module, "_enqueue_sync", queued.append)

    original = google.handler

    async def slow_sync(self: Any, **kwargs: Any) -> Any:
        import asyncio

        await asyncio.sleep(1)

    monkeypatch.setattr("app.services.google_calendar.GoogleCalendarService.sync", slow_sync)
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert original is not None
    assert resp.status_code == 200
    body = resp.json()
    assert body["connected"] is True
    assert body["last_synced_at"] is None and body["imported_count"] == 0
    assert queued == [str(user.id)]
    assert await db_session.get(GoogleCalendarLink, user.id) is not None  # conexión guardada


async def test_connect_requires_code(db_session: AsyncSession, google: FakeGoogle) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await client.post(_URL, json={}, headers=_bearer(user.id))
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Sincronización
# ---------------------------------------------------------------------------


async def test_sync_upsert_updates_in_place_and_deletes_gone(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    t1, t2 = _soon(24), _soon(48)
    google.set_events(
        [
            timed_event("a", "Uno", t1, t1 + timedelta(hours=1)),
            timed_event("b", "Dos", t2, t2 + timedelta(hours=1)),
        ]
    )
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        first = {e.external_id: e.id for e in await _google_events(db_session, user.id)}
        assert set(first) == {"a", "b"}

        # "a" cambia de título y duración; "b" desaparece de Google.
        google.set_events([timed_event("a", "Uno movido", t1, t1 + timedelta(minutes=90))])
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))

    assert resp.status_code == 200
    assert resp.json()["imported_count"] == 1
    rows = await _google_events(db_session, user.id)
    assert [r.external_id for r in rows] == ["a"]
    assert rows[0].id == first["a"]  # upsert: misma fila
    assert rows[0].title == "Uno movido" and rows[0].duration_min == 90


async def test_sync_cancelled_events_are_deleted(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    t1 = _soon(24)
    google.set_events([timed_event("a", "Uno", t1, t1 + timedelta(hours=1))])
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.set_events([{"id": "a", "status": "cancelled"}])
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    assert resp.json()["imported_count"] == 0
    assert await _google_events(db_session, user.id) == []


async def test_sync_maps_fields_title_fallback_all_day_and_zone(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session, time_zone="America/Argentina/Buenos_Aires")
    t = _soon(24)
    google.set_events(
        [
            timed_event("t", None, t, t + timedelta(seconds=90), time_zone="Europe/Madrid"),
            timed_event("tent", "  Tentativo  ", t, t + timedelta(hours=2), status="tentative"),
            all_day_event("d", "Viaje", "2026-12-20", "2026-12-23"),
        ]
    )
    async with await _client(db_session, google) as client:
        await _connect(client, user)
    rows = {r.external_id: r for r in await _google_events(db_session, user.id)}

    assert rows["t"].title == "Sin título"
    assert rows["t"].duration_min == 2  # 90 s redondea hacia arriba
    assert rows["t"].time_zone == "Europe/Madrid"
    assert rows["t"].source == EventSource.GOOGLE
    assert rows["tent"].title == "Tentativo"
    assert rows["tent"].status == EventStatus.TENTATIVE
    # Google no la mandó: queda la del calendario.
    assert rows["tent"].time_zone == "America/Argentina/Buenos_Aires"

    day = rows["d"]
    assert day.all_day is True
    assert day.duration_min == 3 * 1440  # 3 días
    assert day.time_zone == "America/Argentina/Buenos_Aires"
    local = day.start_at.astimezone(
        __import__("zoneinfo").ZoneInfo("America/Argentina/Buenos_Aires")
    )
    assert (local.year, local.month, local.day, local.hour) == (2026, 12, 20, 0)


async def test_sync_keeps_ynara_events_and_outside_window(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    own = CalendarEvent(
        user_id=user.id,
        title="Mío",
        start_at=_soon(5),
        duration_min=30,
        status=EventStatus.CONFIRMED,
    )
    old = CalendarEvent(
        user_id=user.id,
        title="Viejo",
        start_at=_soon(-24 * 40),
        duration_min=30,
        status=EventStatus.CONFIRMED,
        source=EventSource.GOOGLE,
        external_id="viejo",
    )
    db_session.add_all([own, old])
    await db_session.flush()
    async with await _client(db_session, google) as client:
        await _connect(client, user)  # Google no devuelve nada
    titles = {
        row.title
        for row in (
            await db_session.execute(select(CalendarEvent).where(CalendarEvent.user_id == user.id))
        ).scalars()
    }
    assert titles == {"Mío", "Viejo"}  # el propio y el de fuera de la ventana quedan


async def test_sync_invalid_grant_marks_revoked_and_keeps_events(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    t = _soon(24)
    google.set_events([timed_event("a", "Uno", t, t + timedelta(hours=1))])
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.refresh_status = 400
        google.refresh_body = {"error": "invalid_grant"}
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
        again = await client.post(f"{_URL}/sync", headers=_bearer(user.id))

    body = resp.json()
    assert body["status"] == "revoked" and body["connected"] is False
    assert body["imported_count"] == 1  # los importados se quedan
    link = await db_session.get(GoogleCalendarLink, user.id)
    assert link is not None and link.last_error == "invalid_grant"
    assert again.status_code == 409  # revocada: hay que reconectar


async def test_sync_google_down_keeps_connected_and_records_code(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.events_status = 503
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    assert resp.status_code == 200
    assert resp.json()["status"] == "connected"
    link = await db_session.get(GoogleCalendarLink, user.id)
    assert link is not None and link.last_error == "google_unavailable"


async def test_sync_without_connection_is_409(db_session: AsyncSession, google: FakeGoogle) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    assert resp.status_code == 409


async def test_sync_is_rate_limited_per_user(
    db_session: AsyncSession, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    limited = google_settings().model_copy(update={"google_calendar_sync_max_requests": 2})
    patch_settings(monkeypatch, limited)
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        codes = [
            (await client.post(f"{_URL}/sync", headers=_bearer(user.id))).status_code
            for _ in range(3)
        ]
    assert codes == [200, 200, 429]


async def test_sync_does_not_cross_users(db_session: AsyncSession, google: FakeGoogle) -> None:
    a, b = await _seed_user(db_session), await _seed_user(db_session)
    t = _soon(24)
    google.set_events([timed_event("x", "De A", t, t + timedelta(hours=1))])
    async with await _client(db_session, google) as client:
        await _connect(client, a)
        resp = await client.get(_URL, headers=_bearer(b.id))
    assert resp.json()["imported_count"] == 0
    assert await _google_events(db_session, b.id) == []


# ---------------------------------------------------------------------------
# Desconectar
# ---------------------------------------------------------------------------


async def test_disconnect_revokes_and_deletes_link_and_events(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    t = _soon(24)
    google.set_events([timed_event("a", "Uno", t, t + timedelta(hours=1))])
    own = CalendarEvent(
        user_id=user.id,
        title="Mío",
        start_at=_soon(2),
        duration_min=30,
        status=EventStatus.CONFIRMED,
    )
    db_session.add(own)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        resp = await client.delete(_URL, headers=_bearer(user.id))
        after = await client.get(_URL, headers=_bearer(user.id))

    assert resp.status_code == 204
    revoked = google.calls_to("/revoke")
    assert revoked and revoked[0][2]["token"] == REFRESH_TOKEN
    assert await db_session.get(GoogleCalendarLink, user.id) is None
    assert await _google_events(db_session, user.id) == []
    assert after.json()["connected"] is False
    survivors = await db_session.scalar(
        select(func.count()).select_from(CalendarEvent).where(CalendarEvent.user_id == user.id)
    )
    assert survivors == 1  # el evento propio sigue


async def test_disconnect_still_deletes_when_google_revoke_fails(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.revoke_status = 500
        resp = await client.delete(_URL, headers=_bearer(user.id))
    assert resp.status_code == 204
    assert await db_session.get(GoogleCalendarLink, user.id) is None


# ---------------------------------------------------------------------------
# Solo lectura de los importados
# ---------------------------------------------------------------------------


async def _imported_event(
    client: httpx.AsyncClient, db_session: AsyncSession, google: FakeGoogle, user: User
) -> CalendarEvent:
    t = _soon(24)
    google.set_events([timed_event("a", "Importado", t, t + timedelta(hours=1))])
    await _connect(client, user)
    (event,) = await _google_events(db_session, user.id)
    return event


async def test_patch_and_delete_imported_event_are_409(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        event = await _imported_event(client, db_session, google, user)
        patch = await client.patch(
            f"/v1/events/{event.id}", json={"title": "Otro"}, headers=_bearer(user.id)
        )
        delete = await client.delete(f"/v1/events/{event.id}", headers=_bearer(user.id))
        listing = await client.get("/v1/events", headers=_bearer(user.id))

    for resp in (patch, delete):
        assert resp.status_code == 409
        assert resp.json()["detail"]["code"] == "event_read_only"
    assert event.title == "Importado"
    assert listing.json()["items"][0]["source"] == "google"


async def test_own_event_is_editable_and_exposes_source_ynara(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        created = await client.post(
            "/v1/events",
            json={"title": "Propio", "start_at": _soon(3).isoformat(), "duration_min": 30},
            headers=_bearer(user.id),
        )
        patched = await client.patch(
            f"/v1/events/{created.json()['id']}",
            json={"title": "Editado"},
            headers=_bearer(user.id),
        )
    assert created.json()["source"] == "ynara"
    assert patched.status_code == 200 and patched.json()["title"] == "Editado"


async def test_agent_tools_refuse_imported_events(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        event = await _imported_event(client, db_session, google, user)
    store = CalendarEventStore(db_session, user.id)

    updated = await AgentUpdateEventTool(store).execute(
        {"event_id": str(event.id), "title": "Nuevo"}
    )
    deleted = await AgentDeleteEventTool(store).execute(
        {"event_id": str(event.id), "confirmed": True}
    )
    for result in (updated, deleted):
        assert result["error"]["code"] == "event_read_only"  # type: ignore[index]
        assert "Google Calendar" in result["error"]["message"]  # type: ignore[index]
        assert "solo lectura" in result["error"]["message"]  # type: ignore[index]
    refreshed = await db_session.get(CalendarEvent, event.id)
    assert refreshed is not None and refreshed.title == "Importado"


# ---------------------------------------------------------------------------
# Exportación y borrado de la cuenta
# ---------------------------------------------------------------------------


async def test_account_export_has_link_status_without_token_and_event_source(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _imported_event(client, db_session, google, user)
        resp = await client.get("/v1/users/me/export", headers=_bearer(user.id))
    assert resp.status_code == 200
    body = resp.json()
    assert body["google_calendar"]["status"] == "connected"
    assert set(body["google_calendar"]) == {"status", "last_synced_at", "connected_at"}
    assert body["events"][0]["source"] == "google"
    assert REFRESH_TOKEN not in resp.text and "refresh_token" not in resp.text


async def test_account_export_without_connection_has_null_link(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await client.get("/v1/users/me/export", headers=_bearer(user.id))
    assert resp.json()["google_calendar"] is None


async def test_account_delete_revokes_google_token_first(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    from app.core.security import hash_password

    user = await _seed_user(db_session)
    user.password_hash = hash_password("pw-sintetica-99")
    await db_session.flush()
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        resp = await client.request(
            "DELETE", "/v1/users/me", json={"password": "pw-sintetica-99"}, headers=_bearer(user.id)
        )
    assert resp.status_code == 204
    revoked = google.calls_to("/revoke")
    assert revoked and revoked[0][2]["token"] == REFRESH_TOKEN
    assert (
        await db_session.scalar(
            select(func.count())
            .select_from(GoogleCalendarLink)
            .where(GoogleCalendarLink.user_id == user.id)
        )
        == 0
    )  # cascada


async def test_account_delete_goes_on_if_google_revoke_fails(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    from app.core.security import hash_password

    user = await _seed_user(db_session)
    user.password_hash = hash_password("pw-sintetica-99")
    await db_session.flush()
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.revoke_status = 500
        resp = await client.request(
            "DELETE", "/v1/users/me", json={"password": "pw-sintetica-99"}, headers=_bearer(user.id)
        )
    assert resp.status_code == 204


# ---------------------------------------------------------------------------
# Cifrado: la key del token no es la de la memoria
# ---------------------------------------------------------------------------


async def test_stored_token_is_not_decryptable_with_memory_key(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    from cryptography.exceptions import InvalidTag

    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
    link = await db_session.get(GoogleCalendarLink, user.id)
    assert link is not None
    with pytest.raises(InvalidTag):
        decrypt_for_user(user.id, link.refresh_token_enc)
    assert encrypt_google_token(user.id, "x") != encrypt_google_token(user.id, "x")  # nonce fresco
    assert CALENDAR_SCOPE.endswith("calendar.events.readonly")


# ---------------------------------------------------------------------------
# Revisión: día completo en el huso del calendario, reconexión, locks, límites
# ---------------------------------------------------------------------------


async def test_all_day_is_anchored_in_the_calendar_zone_not_the_profile_zone(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    """Durante el onboarding ``users.time_zone`` es UTC: no puede correr el día."""
    user = await _seed_user(db_session, time_zone="UTC")
    google.calendar_time_zone = "America/Argentina/Buenos_Aires"
    google.set_events([all_day_event("d", "Feriado", "2026-12-25", "2026-12-26")])
    async with await _client(db_session, google) as client:
        await _connect(client, user)
    (row,) = await _google_events(db_session, user.id)
    assert row.time_zone == "America/Argentina/Buenos_Aires"
    assert row.start_at == datetime(2026, 12, 25, 3, 0, tzinfo=UTC)  # 00:00 en Buenos Aires
    local = row.start_at.astimezone(ZoneInfo("America/Argentina/Buenos_Aires"))
    assert (local.month, local.day, local.hour) == (12, 25, 0)


async def test_next_sync_corrects_rows_anchored_in_the_wrong_zone(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session, time_zone="UTC")
    google.calendar_time_zone = None  # sin huso de Google: cae al del perfil (UTC)
    google.set_events([all_day_event("d", "Feriado", "2026-12-25", "2026-12-26")])
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        (before,) = await _google_events(db_session, user.id)
        assert before.start_at == datetime(2026, 12, 25, 0, 0, tzinfo=UTC)
        google.calendar_time_zone = "America/Argentina/Buenos_Aires"
        await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    (after,) = await _google_events(db_session, user.id)
    assert after.id == before.id
    assert after.start_at == datetime(2026, 12, 25, 3, 0, tzinfo=UTC)


async def test_reconnect_keeps_the_new_token_without_revoking(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    # Reconectar no revoca el token viejo: el /revoke de Google mata el grant entero y, con
    # la misma cuenta de Google, se llevaría puesto el token recién recibido.
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.token_body["refresh_token"] = "refresh-nuevo-sintetico"
        await _connect(client, user)
    assert google.calls_to("/revoke") == []
    link = await db_session.get(GoogleCalendarLink, user.id)
    assert link is not None
    assert decrypt_google_token(user.id, link.refresh_token_enc) == "refresh-nuevo-sintetico"


async def test_connect_and_disconnect_are_rate_limited(
    db_session: AsyncSession, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    limited = google_settings().model_copy(update={"google_calendar_link_max_requests": 2})
    patch_settings(monkeypatch, limited)
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        first = await _connect(client, user)
        deleted = await client.delete(_URL, headers=_bearer(user.id))
        blocked_connect = await _connect(client, user)
        blocked_delete = await client.delete(_URL, headers=_bearer(user.id))
    assert (first.status_code, deleted.status_code) == (200, 204)
    assert blocked_connect.status_code == 429 and blocked_delete.status_code == 429
    assert blocked_connect.headers["Retry-After"] == str(
        limited.google_calendar_link_window_seconds
    )


async def test_disconnect_locks_the_link_before_deleting_events(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    from sqlalchemy import event

    user = await _seed_user(db_session)
    t = _soon(24)
    google.set_events([timed_event("a", "Uno", t, t + timedelta(hours=1))])
    statements: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    async with await _client(db_session, google) as client:
        await _connect(client, user)
        bind = await db_session.connection()
        event.listen(bind.sync_connection, "before_cursor_execute", record)
        try:
            await client.delete(_URL, headers=_bearer(user.id))
        finally:
            event.remove(bind.sync_connection, "before_cursor_execute", record)
    lock = next(i for i, sql in enumerate(statements) if "FOR UPDATE" in sql)
    delete_events = next(
        i for i, sql in enumerate(statements) if "DELETE FROM calendar_events" in sql
    )
    assert lock < delete_events


async def test_sync_does_not_hold_a_transaction_while_waiting_for_google(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    states: list[bool] = []
    google.on_request = lambda: states.append(db_session.in_transaction())
    service = GoogleCalendarService(db_session, user.id, google.client())
    await service.connect("codigo")
    await db_session.commit()
    states.clear()
    await service.sync()
    # refresh del access token + events.list: sin transacción abierta en ninguno.
    assert states == [False, False]


async def test_connect_survives_a_broken_session_after_the_inline_timeout(
    db_session: AsyncSession, google: FakeGoogle, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    import app.api.v1.google_calendar as module

    monkeypatch.setattr(module, "INLINE_SYNC_TIMEOUT_S", 0.05)
    monkeypatch.setattr(module, "_enqueue_sync", lambda _uid: None)

    async def slow_sync(self: Any, **kwargs: Any) -> Any:
        await asyncio.sleep(1)

    monkeypatch.setattr("app.services.google_calendar.GoogleCalendarService.sync", slow_sync)
    real_rollback = db_session.rollback
    calls = {"n": 0}

    async def flaky_rollback() -> None:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("conexión rota por la cancelación")
        await real_rollback()

    monkeypatch.setattr(db_session, "rollback", flaky_rollback)
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        resp = await _connect(client, user)
    assert calls["n"] == 1  # el rollback roto se guardó y se cerró la sesión
    assert resp.status_code == 200
    assert resp.json()["connected"] is True and resp.json()["last_synced_at"] is None


async def test_403_quota_on_sync_keeps_the_link_retryable(
    db_session: AsyncSession, google: FakeGoogle
) -> None:
    user = await _seed_user(db_session)
    async with await _client(db_session, google) as client:
        await _connect(client, user)
        google.events_status = 403
        google.events_error_body = {"error": {"errors": [{"reason": "rateLimitExceeded"}]}}
        resp = await client.post(f"{_URL}/sync", headers=_bearer(user.id))
    assert resp.json()["status"] == "connected"  # transitorio: no pasa a error
