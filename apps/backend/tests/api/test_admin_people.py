"""``GET /v1/admin/people`` por HTTP, sin base: gate, forma y que no salga el mail entero.

La sesión es un doble que devuelve las filas ya armadas; la consulta real se prueba en
``tests/services/test_admin_people.py`` (integración).
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.deps import get_current_admin, get_db
from app.core.security import create_access_token
from app.main import app
from app.models.admin_audit import AdminAudit
from app.services.usage import DailyUsageRow, LlmUsageStore, usage_day

_USER = uuid.UUID("11111111-1111-4111-8111-111111111111")
_EMAIL = "sofia.perez@example.com"
_JOINED = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
_LAST = datetime(2026, 12, 29, 15, 0, tzinfo=UTC)


def _row(display_name: str = "Sofi") -> SimpleNamespace:
    return SimpleNamespace(
        id=_USER,
        display_name=display_name,
        email=_EMAIL,
        created_at=_JOINED,
        has_password=True,
        has_google=True,
        onboarding_completed=True,
        is_admin=False,
        premium_until=None,
        last_chat_at=_LAST,
        chats=4,
        active_days=2,
    )


@pytest.fixture
def _db(request: pytest.FixtureRequest) -> Iterator[MagicMock]:
    result = MagicMock()
    result.all.return_value = [_row(getattr(request, "param", "Sofi"))]
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    session.scalar = AsyncMock(return_value=1)
    session.commit = AsyncMock()
    # Sin cuenta detrás del token: el gate de admin la busca y no la encuentra.
    session.get = AsyncMock(return_value=None)

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    try:
        yield session
    finally:
        app.dependency_overrides.clear()


async def _get(path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get(path, headers=headers)


@pytest.mark.usefixtures("_db")
async def test_people_without_admin_is_401() -> None:
    assert (await _get("/v1/admin/people")).status_code == 401
    token = create_access_token(str(uuid.uuid4()))
    resp = await _get("/v1/admin/people", {"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401
    assert "sofia" not in resp.text


@pytest.mark.usefixtures("_db")
async def test_people_never_carries_the_whole_email(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    asked: list[object] = []

    async def _daily(self: LlmUsageStore, *, since: object, user_ids: object) -> list[object]:
        asked.append(user_ids)
        return [
            DailyUsageRow(
                day=usage_day(_LAST),
                user_id=_USER,
                model="claude-sonnet-5-5",
                prompt_tokens=10,
                completion_tokens=1,
                calls=2,
                unknown_calls=1,
                cost_micros=1500,
            )
        ]

    monkeypatch.setattr(LlmUsageStore, "daily", _daily)
    app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()

    with caplog.at_level(logging.DEBUG):
        resp = await _get("/v1/admin/people?range=30d&limit=10&offset=0")

    assert resp.status_code == 200
    assert _EMAIL not in resp.text
    assert "sofia" not in resp.text
    assert "sofia" not in caplog.text
    assert asked == [[_USER]]
    assert resp.json() == {
        "total": 1,
        "items": [
            {
                "user_id": str(_USER),
                "display_name": "Sofi",
                "email_masked": "so•••@example.com",
                "joined_at": "2026-12-01T12:00:00Z",
                "last_chat_at": "2026-12-29T15:00:00Z",
                "sign_in": ["password", "google"],
                "onboarding_completed": True,
                "is_team": False,
                "plan": "free",
                "premium_until": None,
                "chats": 4,
                "active_days": 2,
                "cost_micros": 1500,
                "cost_incomplete": True,
            }
        ],
    }


@pytest.mark.usefixtures("_db")
@pytest.mark.parametrize("_db", [_EMAIL], indirect=True)
async def test_an_email_as_the_name_is_masked_too(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(LlmUsageStore, "daily", AsyncMock(return_value=[]))
    app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()

    resp = await _get("/v1/admin/people")

    assert resp.json()["items"][0]["display_name"] == "so•••@example.com"
    assert "sofia" not in resp.text


async def test_each_read_is_audited_without_personal_data(
    _db: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(LlmUsageStore, "daily", AsyncMock(return_value=[]))
    admin_id = uuid.uuid4()
    app.dependency_overrides[get_current_admin] = lambda: admin_id

    assert (await _get("/v1/admin/people?range=30d&limit=10&offset=1000000")).status_code == 200

    [call] = _db.add.call_args_list
    audit = call.args[0]
    assert isinstance(audit, AdminAudit)
    assert (audit.admin_id, audit.action, audit.target_id) == (admin_id, "people.list", None)
    assert audit.meta == {"range": "30d", "limit": 10, "offset": 1_000_000}
    _db.commit.assert_awaited_once()


@pytest.mark.usefixtures("_db")
async def test_a_read_that_cannot_be_audited_is_not_served(
    _db: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(LlmUsageStore, "daily", AsyncMock(return_value=[]))
    app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()
    _db.commit = AsyncMock(side_effect=RuntimeError("sin base"))

    with pytest.raises(RuntimeError):
        await _get("/v1/admin/people")


@pytest.mark.usefixtures("_db")
@pytest.mark.parametrize(
    "query", ["range=1y", "limit=0", "limit=101", "offset=-1", "offset=1000001"]
)
async def test_people_rejects_params_out_of_range(query: str) -> None:
    app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()
    assert (await _get(f"/v1/admin/people?{query}")).status_code == 422
