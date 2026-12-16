"""Tests E2E de ``/v1/push`` (avisos por Web Push, ADR-042), con los botones de
``/v1/push/actions``.

``integration``: tocan la DB de tests dedicada vía ``db_session`` (mismo patrón que
``test_devices.py``). El envío real se reemplaza por un notifier fake: la criptografía y el
HTTP del servicio de push se prueban en ``tests/services/test_notifications.py``.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from httpx import ASGITransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.api.v1.push as push_router
import app.core.ratelimit as ratelimit
from app.core.config import Settings, get_settings
from app.core.deps import get_db, get_token_store
from app.core.push_action_token import _key, create_push_action_token
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.enums import DevicePlatform, ReminderStatus
from app.integrations.web_push_crypto import b64url_encode, public_key_b64
from app.main import app
from app.models.device_token import DeviceToken
from app.models.reminder import Reminder
from app.models.user import User
from app.services.devices import MAX_DEVICE_TOKENS_PER_USER
from app.services.notifications import DeliveryReport, PushMessage, WebPushTarget
from app.services.push_actions import SNOOZE

pytestmark = pytest.mark.integration

_ENDPOINT = "https://fcm.googleapis.com/fcm/send/sub-1"


def _keys() -> dict[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    return {"p256dh": public_key_b64(key), "auth": b64url_encode(b"0123456789abcdef")}


def _subscription(endpoint: str = _ENDPOINT) -> dict[str, object]:
    return {"endpoint": endpoint, "expirationTime": None, "keys": _keys()}


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _client(db_session: AsyncSession) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture(autouse=True)
def _clear_overrides() -> AsyncIterator[None]:
    yield
    app.dependency_overrides.clear()


async def _rows(session: AsyncSession, endpoint: str = _ENDPOINT) -> list[DeviceToken]:
    stmt = select(DeviceToken).where(DeviceToken.token == endpoint)
    return list((await session.execute(stmt)).scalars())


class _FakeNotifier:
    def __init__(self, gone: Sequence[str] = ()) -> None:
        self.gone = list(gone)
        self.calls: list[tuple[list[WebPushTarget], PushMessage]] = []

    async def send(
        self, *, targets: Sequence[WebPushTarget], message: PushMessage
    ) -> DeliveryReport:
        self.calls.append((list(targets), message))
        live = [t for t in targets if t.endpoint not in self.gone]
        return DeliveryReport(sent=len(live), gone=[t.endpoint for t in targets if t not in live])


def _use_notifier(monkeypatch: pytest.MonkeyPatch, notifier: _FakeNotifier) -> None:
    @asynccontextmanager
    async def _open(_settings: Settings) -> AsyncIterator[_FakeNotifier]:
        yield notifier

    monkeypatch.setattr(push_router, "open_notifier", _open)


# --- config -------------------------------------------------------------------------


def _settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "VAPID_PUBLIC_KEY": "",
        "VAPID_PRIVATE_KEY": "",
        "VAPID_SUBJECT": "",
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


async def test_config_with_vapid_returns_the_public_key(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = ec.generate_private_key(ec.SECP256R1())
    private = b64url_encode(key.private_numbers().private_value.to_bytes(32, "big"))
    configured = _settings(
        VAPID_PUBLIC_KEY=public_key_b64(key),
        VAPID_PRIVATE_KEY=private,
        VAPID_SUBJECT="mailto:a@b.c",
    )
    monkeypatch.setattr(push_router, "get_settings", lambda: configured)
    user = await _seed_user(db_session)
    async with _client(db_session) as client:
        resp = await client.get("/v1/push/config", headers=_bearer(user.id))
    assert resp.json() == {"public_key": public_key_b64(key)}
    assert private not in resp.text


async def test_config_without_vapid_is_null(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(push_router, "get_settings", _settings)
    user = await _seed_user(db_session)
    async with _client(db_session) as client:
        resp = await client.get("/v1/push/config", headers=_bearer(user.id))
        anonymous = await client.get("/v1/push/config")
    assert resp.status_code == 200
    assert resp.json() == {"public_key": None}
    assert anonymous.status_code == 401


# --- subscriptions ------------------------------------------------------------------


async def test_subscribe_stores_a_web_row_with_keys(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    body = _subscription()
    async with _client(db_session) as client:
        resp = await client.post("/v1/push/subscriptions", headers=_bearer(user.id), json=body)
    assert resp.status_code == 204
    [row] = await _rows(db_session)
    assert row.user_id == user.id
    assert row.platform is DevicePlatform.WEB
    assert row.p256dh == body["keys"]["p256dh"]  # type: ignore[index]
    assert row.auth == body["keys"]["auth"]  # type: ignore[index]


async def test_subscribe_accepts_a_long_wns_endpoint(db_session: AsyncSession) -> None:
    """Un endpoint de WNS (Edge en Windows) puede pasar los 512 caracteres."""
    user = await _seed_user(db_session)
    endpoint = "https://wns2-par02p.notify.windows.com/w/?token=" + "A" * 900
    async with _client(db_session) as client:
        resp = await client.post(
            "/v1/push/subscriptions", headers=_bearer(user.id), json=_subscription(endpoint)
        )
    assert resp.status_code == 204
    [row] = await _rows(db_session, endpoint)
    assert row.user_id == user.id


async def test_subscribe_again_updates_keys_and_reassigns(db_session: AsyncSession) -> None:
    first = await _seed_user(db_session)
    second = await _seed_user(db_session)
    async with _client(db_session) as client:
        await client.post("/v1/push/subscriptions", headers=_bearer(first.id), json=_subscription())
        renewed = _subscription()
        resp = await client.post("/v1/push/subscriptions", headers=_bearer(second.id), json=renewed)
    assert resp.status_code == 204
    [row] = await _rows(db_session)
    assert row.user_id == second.id
    assert row.p256dh == renewed["keys"]["p256dh"]  # type: ignore[index]


@pytest.mark.parametrize(
    "body",
    [
        {**_subscription("http://fcm.googleapis.com/fcm/send/x")},
        {**_subscription("https://api:8000/v1/health")},
        {**_subscription("https://169.254.169.254/latest")},
        {"endpoint": _ENDPOINT, "keys": {"p256dh": "AAAA", "auth": "AAAA"}},
        {"endpoint": _ENDPOINT},
        {**_subscription(), "extra": 1},
        {**_subscription("https://fcm.googleapis.com/" + "x" * 2100)},
    ],
)
async def test_subscribe_rejects_bad_bodies_without_echoing(
    db_session: AsyncSession, body: dict[str, object]
) -> None:
    user = await _seed_user(db_session)
    async with _client(db_session) as client:
        resp = await client.post("/v1/push/subscriptions", headers=_bearer(user.id), json=body)
    assert resp.status_code == 422
    assert "api:8000" not in resp.text
    assert "169.254" not in resp.text


async def test_subscribe_respects_the_device_cap(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    for i in range(MAX_DEVICE_TOKENS_PER_USER):
        db_session.add(DeviceToken(user_id=user.id, platform=DevicePlatform.IOS, token=f"t{i}"))
    await db_session.flush()
    async with _client(db_session) as client:
        resp = await client.post(
            "/v1/push/subscriptions", headers=_bearer(user.id), json=_subscription()
        )
    assert resp.status_code == 429


async def test_unsubscribe_is_idempotent_and_only_deletes_own(db_session: AsyncSession) -> None:
    owner = await _seed_user(db_session)
    other = await _seed_user(db_session)
    async with _client(db_session) as client:
        await client.post("/v1/push/subscriptions", headers=_bearer(owner.id), json=_subscription())
        foreign = await client.request(
            "DELETE",
            "/v1/push/subscriptions",
            headers=_bearer(other.id),
            json={"endpoint": _ENDPOINT},
        )
        assert foreign.status_code == 204
        assert len(await _rows(db_session)) == 1

        own = await client.request(
            "DELETE",
            "/v1/push/subscriptions",
            headers=_bearer(owner.id),
            json={"endpoint": _ENDPOINT},
        )
        again = await client.request(
            "DELETE",
            "/v1/push/subscriptions",
            headers=_bearer(owner.id),
            json={"endpoint": _ENDPOINT},
        )
    assert own.status_code == 204
    assert again.status_code == 204
    assert await _rows(db_session) == []


# --- test ---------------------------------------------------------------------------


async def test_test_push_without_subscriptions_sends_zero(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    async with _client(db_session) as client:
        resp = await client.post("/v1/push/test", headers=_bearer(user.id))
    assert resp.status_code == 202
    assert resp.json() == {"sent": 0}


async def test_test_push_goes_only_to_own_subscriptions_and_drops_gone(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = await _seed_user(db_session)
    other = await _seed_user(db_session)
    dead = "https://updates.push.services.mozilla.com/wpush/v2/dead"
    notifier = _FakeNotifier(gone=[dead])
    _use_notifier(monkeypatch, notifier)
    async with _client(db_session) as client:
        for endpoint in (_ENDPOINT, dead):
            await client.post(
                "/v1/push/subscriptions", headers=_bearer(owner.id), json=_subscription(endpoint)
            )
        await client.post(
            "/v1/push/subscriptions",
            headers=_bearer(other.id),
            json=_subscription("https://fcm.googleapis.com/fcm/send/other"),
        )
        resp = await client.post("/v1/push/test", headers=_bearer(owner.id))

    assert resp.status_code == 202
    assert resp.json() == {"sent": 1}
    [(targets, message)] = notifier.calls
    assert {t.endpoint for t in targets} == {_ENDPOINT, dead}
    assert (message.title, message.body, message.url, message.tag) == (
        "Ynara",
        "Así te van a llegar los avisos.",
        "/tu",
        "test",
    )
    assert await _rows(db_session, dead) == []
    assert len(await _rows(db_session)) == 1


async def test_test_push_is_rate_limited(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    limited = _settings(PUSH_TEST_MAX_REQUESTS=2)
    monkeypatch.setattr(push_router, "get_settings", lambda: limited)
    monkeypatch.setattr(ratelimit, "get_settings", lambda: limited)
    user = await _seed_user(db_session)
    async with _client(db_session) as client:
        codes = [
            (await client.post("/v1/push/test", headers=_bearer(user.id))).status_code
            for _ in range(3)
        ]
        last = await client.post("/v1/push/test", headers=_bearer(user.id))
    assert codes == [202, 202, 429]
    assert "Retry-After" in last.headers


# --- actions (los botones del aviso de un recordatorio) -------------------------------


async def _seed_reminder(
    session: AsyncSession, user_id: uuid.UUID, *, status: ReminderStatus = ReminderStatus.SENT
) -> Reminder:
    reminder = Reminder(
        user_id=user_id,
        text="Sacar la ropa",
        remind_at=datetime.now(UTC) - timedelta(minutes=1),
        status=status,
    )
    session.add(reminder)
    await session.flush()
    await session.refresh(reminder)
    return reminder


def _action_token(user_id: uuid.UUID, reminder_id: uuid.UUID, **kwargs: object) -> str:
    return create_push_action_token(
        user_id=user_id,
        reminder_id=reminder_id,
        settings=get_settings(),
        **kwargs,  # type: ignore[arg-type]
    )


async def test_action_done_closes_the_reminder_without_a_session(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 204
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.DONE


async def test_action_snooze_moves_it_ten_minutes_and_rearms_it(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    before = datetime.now(UTC)
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "snooze"})
    after = datetime.now(UTC)
    assert res.status_code == 204
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.PENDING
    assert before + SNOOZE <= reminder.remind_at <= after + SNOOZE


async def test_action_token_is_single_use(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    async with _client(db_session) as client:
        first = await client.post("/v1/push/actions", json={"token": token, "action": "snooze"})
        again = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert (first.status_code, again.status_code) == (204, 410)
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.PENDING  # el segundo no hizo nada


async def test_action_with_an_expired_token_is_401(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(
        user.id, reminder.id, now=datetime.now(UTC) - timedelta(hours=24, seconds=5)
    )
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 401
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


async def test_action_with_a_wrong_audience_is_401(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    claims = {
        "aud": "otra-cosa",
        "sub": str(user.id),
        "rid": str(reminder.id),
        "jti": uuid.uuid4().hex,
        "exp": int((datetime.now(UTC) + timedelta(hours=1)).timestamp()),
    }
    token = jwt.encode(claims, _key(get_settings()), algorithm="HS256")
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 401


async def test_action_with_a_session_token_is_401(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    await _seed_reminder(db_session, user.id)
    token = create_access_token(str(user.id))
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 401


async def test_action_on_another_users_reminder_is_404(db_session: AsyncSession) -> None:
    owner = await _seed_user(db_session)
    other = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, owner.id)
    token = _action_token(other.id, reminder.id)  # el token es de otra persona
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 404
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


async def test_action_on_a_deleted_reminder_is_404(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    await db_session.delete(reminder)
    await db_session.flush()
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 404


async def test_action_rejects_bad_bodies_without_echoing_the_token(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "borrar"})
    assert res.status_code == 422
    assert token not in res.text


async def test_action_without_redis_is_503(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)

    store = InMemoryTokenStore()

    async def _down(key: str, *, ttl_seconds: int) -> bool:
        raise TokenStoreUnavailableError("sin redis")

    monkeypatch.setattr(store, "claim_flag", _down)
    app.dependency_overrides[get_token_store] = lambda: store
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 503
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


async def test_action_is_rate_limited_by_ip(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    limited = _settings(PUSH_ACTION_MAX_REQUESTS=2)
    monkeypatch.setattr(push_router, "get_settings", lambda: limited)
    monkeypatch.setattr(ratelimit, "get_settings", lambda: limited)
    body = {"token": "no-sirve", "action": "done"}
    async with _client(db_session) as client:
        codes = [(await client.post("/v1/push/actions", json=body)).status_code for _ in range(3)]
    assert codes == [401, 401, 429]


async def test_garbage_tokens_do_not_block_a_valid_button(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Detrás del proxy, todos comparten IP: la basura gasta su bucket, no el de la persona.
    limited = _settings(PUSH_ACTION_MAX_REQUESTS=2)
    monkeypatch.setattr(push_router, "get_settings", lambda: limited)
    monkeypatch.setattr(ratelimit, "get_settings", lambda: limited)
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)
    garbage = {"token": "no-sirve", "action": "done"}
    async with _client(db_session) as client:
        for _ in range(3):
            await client.post("/v1/push/actions", json=garbage)
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 204


async def test_action_preflight_is_allowed_from_the_web_origin(
    db_session: AsyncSession,
) -> None:
    origin = get_settings().cors_origins[0]
    async with _client(db_session) as client:
        res = await client.options(
            "/v1/push/actions",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
    assert res.status_code == 200
    assert res.headers["access-control-allow-origin"] == origin


@pytest.mark.parametrize("status", [ReminderStatus.DONE, ReminderStatus.PENDING])
async def test_action_snooze_from_a_stale_alert_rearms_it(
    db_session: AsyncSession, status: ReminderStatus
) -> None:
    # El aviso quedó en pantalla y la persona ya lo cerró (o lo movió) desde Hoy: «En 10
    # minutos» vuelve a armarlo a ahora + 10.
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id, status=status)
    token = _action_token(user.id, reminder.id)
    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "snooze"})
    assert res.status_code == 204
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.PENDING
    assert reminder.remind_at > datetime.now(UTC)


async def test_a_failed_action_releases_the_token(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await _seed_user(db_session)
    reminder = await _seed_reminder(db_session, user.id)
    token = _action_token(user.id, reminder.id)

    async def _boom(*_args: object, **_kwargs: object) -> bool:
        raise RuntimeError("se cayó la DB")

    with monkeypatch.context() as patched:
        patched.setattr(push_router, "apply_push_action", _boom)
        async with _client(db_session) as client:
            with pytest.raises(RuntimeError):
                await client.post("/v1/push/actions", json={"token": token, "action": "done"})

    async with _client(db_session) as client:
        res = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert res.status_code == 204
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.DONE


async def test_a_404_keeps_the_token_used(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    token = _action_token(user.id, uuid.uuid4())
    async with _client(db_session) as client:
        first = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
        again = await client.post("/v1/push/actions", json={"token": token, "action": "done"})
    assert (first.status_code, again.status_code) == (404, 410)
