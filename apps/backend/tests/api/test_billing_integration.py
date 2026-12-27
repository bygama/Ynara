"""``/v1/billing/*``, el otorgamiento del admin, el borrado de la cuenta y la reconciliación
(ADR-043). Integración.

DB de tests vía ``db_session`` y Mercado Pago simulado con ``httpx.MockTransport``
(``tests/mercadopago_fakes.py``): el cliente real corre contra respuestas de mentira, sin
red. Datos sintéticos. El ``user_id`` sale siempre del JWT.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from httpx import ASGITransport
from pydantic import SecretStr
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1 import billing
from app.core.deps import get_db, get_mercadopago_client, get_token_store
from app.core.security import create_access_token, hash_password
from app.core.token_store import InMemoryTokenStore
from app.core.voice_quota import reserve_speech_chars, reserve_stt_seconds
from app.enums import SubscriptionStatus
from app.main import app
from app.models.admin_audit import AdminAudit
from app.models.subscription import Subscription
from app.models.user import User
from app.workflows import billing_reconcile
from tests.mercadopago_fakes import FakeMercadoPago, billing_settings, sign

pytestmark = pytest.mark.integration

_WEBHOOK = "/v1/billing/webhooks/mercadopago"
_GRACE = timedelta(days=3)
# Holgura para comparar contra ``now`` del endpoint.
_SLACK = timedelta(minutes=5)


@pytest.fixture
def mp(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeMercadoPago]:
    settings = billing_settings(enabled=True)
    monkeypatch.setattr(billing, "get_settings", lambda: settings)
    yield FakeMercadoPago()
    app.dependency_overrides.clear()


@pytest.fixture
def store() -> InMemoryTokenStore:
    return InMemoryTokenStore()


def _client(
    db_session: AsyncSession, fake: FakeMercadoPago | None, store: InMemoryTokenStore
) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    app.dependency_overrides[get_mercadopago_client] = lambda: (
        fake.client() if fake is not None else None
    )
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def _seed_user(
    session: AsyncSession,
    *,
    email: str | None = None,
    is_admin: bool = False,
    password: str | None = None,
) -> User:
    user = User(
        email=email,
        is_admin=is_admin,
        password_hash=hash_password(password) if password is not None else None,
    )
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _subscriptions(session: AsyncSession, user_id: uuid.UUID) -> list[Subscription]:
    # ``populate_existing``: la fila que dejó el endpoint, no la copia vieja del identity map.
    rows = await session.scalars(
        select(Subscription)
        .where(Subscription.user_id == user_id)
        .order_by(Subscription.created_at)
        .execution_options(populate_existing=True)
    )
    return list(rows)


async def _premium_until(session: AsyncSession, user_id: uuid.UUID) -> datetime | None:
    return await session.scalar(select(User.premium_until).where(User.id == user_id))


async def _webhook(
    client: httpx.AsyncClient, topic: str, data_id: str, body: object = None
) -> httpx.Response:
    request_id = uuid.uuid4().hex  # cada notificación, su id: el webhook descarta repetidas
    return await client.post(
        _WEBHOOK,
        params={"type": topic, "data.id": data_id},
        headers={
            "x-signature": sign(data_id=data_id, request_id=request_id),
            "x-request-id": request_id,
        },
        json=body if body is not None else {"type": topic, "data": {"id": data_id}},
    )


async def _pending(db_session: AsyncSession, mp: FakeMercadoPago) -> tuple[User, Subscription]:
    user = await _seed_user(db_session, email="persona@example.com")
    sub = Subscription(user_id=user.id, status=SubscriptionStatus.PENDING)
    db_session.add(sub)
    await db_session.flush()
    sub.provider_id = mp.add(external_reference=str(sub.id))
    await db_session.flush()
    return user, sub


# ---------------------------------------------------------------------------
# /me y la invariante del cobro apagado
# ---------------------------------------------------------------------------


async def test_me_with_billing_off_is_the_free_plan_without_calls(
    db_session: AsyncSession, store: InMemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(billing, "get_settings", lambda: billing_settings(enabled=False))
    fake = FakeMercadoPago()
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, fake, store) as client:
        resp = await client.get("/v1/billing/me", headers=_bearer(user.id))
    app.dependency_overrides.clear()

    assert resp.status_code == 200
    assert resp.json() == {
        "plan": "free",
        "premium_until": None,
        "billing_enabled": False,
        "price_ars": 8500,
        "subscription": None,
        "usage": {
            "chat_percent": 0,
            "voice_percent": 0,
            "voice_minutes_used": 0,
            "voice_minutes_limit": 30,
        },
        # 6.0 / 2.0 USD por día y 5400 s de voz.
        "premium_usage": {"chat_multiplier": 3, "voice_minutes_limit": 90},
    }
    assert fake.requests == []


async def test_premium_usage_falls_back_to_tokens_without_a_cost_limit(
    db_session: AsyncSession, store: InMemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = billing_settings(
        enabled=False,
        chat_daily_cost_limit_usd=None,
        premium_chat_daily_cost_limit_usd=None,
        chat_daily_token_limit=200_000,
        premium_chat_daily_token_limit=500_000,
        premium_voice_daily_audio_seconds=3659,
    )
    monkeypatch.setattr(billing, "get_settings", lambda: settings)
    user = await _seed_user(db_session)
    async with _client(db_session, None, store) as client:
        body = (await client.get("/v1/billing/me", headers=_bearer(user.id))).json()
    app.dependency_overrides.clear()
    # 2.5 redondea a 2 (redondeo bancario de Python); la voz, piso de los minutos.
    assert body["premium_usage"] == {"chat_multiplier": 2, "voice_minutes_limit": 60}


async def test_me_shows_premium_and_voice_usage(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session)
    user.premium_until = datetime.now(UTC) + timedelta(days=10)
    await db_session.flush()
    await reserve_stt_seconds(store, user_id=str(user.id), size_bytes=2000 * 61, limit=5400)

    async with _client(db_session, mp, store) as client:
        body = (await client.get("/v1/billing/me", headers=_bearer(user.id))).json()

    assert body["plan"] == "premium"
    assert body["premium_until"] is not None
    assert body["billing_enabled"] is True
    # 61 s: 2 minutos (para arriba), contra el tope de Premium (5400 s = 90 min).
    assert body["usage"]["voice_minutes_used"] == 2
    assert body["usage"]["voice_minutes_limit"] == 90
    assert body["usage"]["voice_percent"] == 1
    assert mp.requests == []


async def test_me_voice_percent_counts_what_ynara_reads_aloud(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """Con los caracteres hablados casi agotados, avisa aunque no se haya dictado nada."""
    user = await _seed_user(db_session)
    limit = billing_settings().voice_daily_speech_chars
    await reserve_speech_chars(store, user_id=str(user.id), chars=limit - 1, limit=limit)
    async with _client(db_session, mp, store) as client:
        almost = (await client.get("/v1/billing/me", headers=_bearer(user.id))).json()
        await reserve_speech_chars(store, user_id=str(user.id), chars=1, limit=limit)
        full = (await client.get("/v1/billing/me", headers=_bearer(user.id))).json()

    assert almost["usage"]["voice_percent"] == 99
    assert full["usage"]["voice_percent"] == 100
    assert full["usage"]["voice_minutes_used"] == 0


async def test_billing_off_with_credentials_keeps_existing_subscriptions_alive(
    db_session: AsyncSession, store: InMemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Apagar el cobro no deja a nadie sin baja: con credenciales, sync, webhook y baja
    siguen andando para lo que ya existe; el checkout, no."""
    monkeypatch.setattr(billing, "get_settings", lambda: billing_settings(enabled=False))
    fake = FakeMercadoPago()
    user, sub = await _pending(db_session, fake)
    assert sub.provider_id is not None
    charged = datetime.now(UTC).replace(microsecond=0)
    fake.set_status(sub.provider_id, "authorized")
    fake.charge(sub.provider_id, at=charged)

    async with _client(db_session, fake, store) as client:
        checkout = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        synced = await client.post("/v1/billing/sync", headers=_bearer(user.id))
        hook = await _webhook(client, "subscription_preapproval", sub.provider_id)
        cancel = await client.post("/v1/billing/cancel", headers=_bearer(user.id))
    app.dependency_overrides.clear()

    assert checkout.status_code == 404
    assert synced.status_code == 200
    assert synced.json()["plan"] == "premium"  # un cobro que ya existía y sigue cobrado
    assert hook.status_code == 200
    assert cancel.status_code == 204
    assert fake.preapprovals[sub.provider_id]["status"] == "cancelled"
    assert not any(r.method == "POST" for r in fake.requests)


# ---------------------------------------------------------------------------
# Checkout
# ---------------------------------------------------------------------------


async def test_checkout_creates_the_subscription_and_returns_the_init_point(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, mp, store) as client:
        resp = await client.post(
            "/v1/billing/checkout",
            json={"payer_email": "cuenta-mp@example.com"},
            headers=_bearer(user.id),
        )

    assert resp.status_code == 201
    assert resp.json()["init_point"].startswith("https://www.mercadopago.com.ar/")
    [sub] = await _subscriptions(db_session, user.id)
    assert sub.status is SubscriptionStatus.PENDING
    assert sub.provider_id is not None
    [request] = mp.requests
    sent = json.loads(request.content)
    # El external_reference es el id opaco de la fila: nunca el user_id ni el mail.
    assert sent["external_reference"] == str(sub.id)
    assert str(user.id) not in request.content.decode()
    assert sent["payer_email"] == "cuenta-mp@example.com"
    assert sent["back_url"] == "https://app.ynara.test/tu?plan=vuelta"
    assert sent["auto_recurring"]["transaction_amount"] == 8500
    assert await _premium_until(db_session, user.id) is None


async def test_checkout_defaults_to_the_account_email(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
    assert resp.status_code == 201
    assert json.loads(mp.requests[0].content)["payer_email"] == "persona@example.com"


async def test_checkout_without_any_email_is_422(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session)
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "payer_email_required"
    assert mp.requests == []


async def test_checkout_reuses_a_fresh_pending(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """Un doble toque: la ``pending`` recién creada se reusa (no se crea otra)."""
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, mp, store) as client:
        first = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        second = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))

    assert first.json() == second.json()
    assert len(await _subscriptions(db_session, user.id)) == 1
    assert [r.method for r in mp.requests] == ["POST", "GET"]


async def test_checkout_while_another_is_running_is_409(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session, email="persona@example.com")
    await store.claim_flag(f"billing:checkout:lock:{user.id}", ttl_seconds=60)
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "checkout_in_progress"
    # El que perdió no borra la marca del que está en curso.
    assert not await store.claim_flag(f"billing:checkout:lock:{user.id}", ttl_seconds=60)
    assert mp.requests == []


async def test_checkout_replaces_an_old_pending(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """Pasada la ventana, la ``pending`` vieja se da de baja (estaba atada al mail que no
    coincidía) y se crea otra."""
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, mp, store) as client:
        await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        await db_session.execute(
            update(Subscription)
            .where(Subscription.user_id == user.id)
            .values(created_at=datetime.now(UTC) - timedelta(hours=1))
        )
        resp = await client.post(
            "/v1/billing/checkout",
            json={"payer_email": "otro@example.com"},
            headers=_bearer(user.id),
        )

    assert resp.status_code == 201
    old, new = await _subscriptions(db_session, user.id)
    assert old.status is SubscriptionStatus.CANCELLED
    assert old.cancelled_at is not None
    assert new.status is SubscriptionStatus.PENDING
    assert mp.preapprovals[old.provider_id]["status"] == "cancelled"  # type: ignore[index]
    # Re-consulta antes de cancelar: GET, después PUT, después el alta nueva.
    assert [r.method for r in mp.requests] == ["POST", "GET", "PUT", "POST"]


async def test_checkout_never_cancels_a_subscription_that_was_just_paid(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """La ``pending`` vieja se pagó en otra pestaña: el checkout la re-consulta, la aplica
    como ``authorized`` y responde 409 sin darla de baja."""
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    await db_session.execute(
        update(Subscription)
        .where(Subscription.id == sub.id)
        .values(created_at=datetime.now(UTC) - timedelta(hours=1))
    )
    mp.set_status(sub.provider_id, "authorized")
    mp.charge(sub.provider_id, at=datetime.now(UTC))

    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "subscription_active"
    [row] = await _subscriptions(db_session, user.id)
    assert row.status is SubscriptionStatus.AUTHORIZED
    assert mp.preapprovals[sub.provider_id]["status"] == "authorized"
    assert [r.method for r in mp.requests] == ["GET"]


async def test_checkout_with_an_authorized_subscription_is_409(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    sub.status = SubscriptionStatus.AUTHORIZED
    await db_session.flush()
    mp.set_status(sub.provider_id, "authorized")
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "subscription_active"
    assert not any(r.method in {"POST", "PUT"} for r in mp.requests)


async def test_checkout_when_mercadopago_fails_is_502_and_leaves_no_live_row(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session, email="persona@example.com")
    mp.fail_with = 400
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        # Tampoco queda la marca del checkout en curso.
        again = await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "billing_provider_error"
    assert again.status_code == 201
    failed, _ = await _subscriptions(db_session, user.id)
    assert failed.status is SubscriptionStatus.CANCELLED
    assert failed.provider_id is None


async def test_checkout_is_rate_limited(
    db_session: AsyncSession, store: InMemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = billing_settings(enabled=True, billing_checkout_max_requests=1)
    monkeypatch.setattr(billing, "get_settings", lambda: settings)
    monkeypatch.setattr("app.core.ratelimit.get_settings", lambda: settings)
    fake = FakeMercadoPago()
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, fake, store) as client:
        await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        resp = await client.post("/v1/billing/sync", headers=_bearer(user.id))
    app.dependency_overrides.clear()
    assert resp.status_code == 429
    assert "Retry-After" in resp.headers


# ---------------------------------------------------------------------------
# Premium solo por un cobro confirmado
# ---------------------------------------------------------------------------


async def test_checkout_sync_cancel_does_not_give_a_free_month(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """``authorized`` sin cobro: como mucho la gracia desde ahora, una vez por suscripción.
    Repetir el ciclo no la estira a un mes."""
    user = await _seed_user(db_session, email="persona@example.com")
    next_payment = datetime.now(UTC) + timedelta(days=30)
    async with _client(db_session, mp, store) as client:
        for _ in range(2):
            await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
            [live] = [
                s for s in await _subscriptions(db_session, user.id) if s.cancelled_at is None
            ]
            assert live.provider_id is not None
            mp.set_status(live.provider_id, "authorized", next_payment_date=next_payment)
            await client.post("/v1/billing/sync", headers=_bearer(user.id))
            await client.post("/v1/billing/sync", headers=_bearer(user.id))
            assert (
                await client.post("/v1/billing/cancel", headers=_bearer(user.id))
            ).status_code == 204

    until = await _premium_until(db_session, user.id)
    assert until is not None
    assert until <= datetime.now(UTC) + _GRACE + _SLACK
    assert until < next_payment


async def test_the_provisional_grace_is_once_per_person_not_per_subscription(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    """Días después, otra vuelta de checkout, ``authorized`` sin cobro y baja no vuelve a
    dar la gracia: si no, repetirla cada 3 días sería Premium gratis."""
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, mp, store) as client:
        await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        [first] = await _subscriptions(db_session, user.id)
        assert first.provider_id is not None
        mp.set_status(first.provider_id, "authorized")
        await client.post("/v1/billing/sync", headers=_bearer(user.id))
        assert await _premium_until(db_session, user.id) is not None
        await client.post("/v1/billing/cancel", headers=_bearer(user.id))
        # Pasaron 4 días: la gracia ya venció.
        past = datetime.now(UTC) - timedelta(days=1)
        await db_session.execute(
            update(Subscription)
            .where(Subscription.id == first.id)
            .values(created_at=datetime.now(UTC) - timedelta(days=4))
        )
        await db_session.execute(update(User).where(User.id == user.id).values(premium_until=past))

        await client.post("/v1/billing/checkout", json={}, headers=_bearer(user.id))
        [second] = [s for s in await _subscriptions(db_session, user.id) if s.id != first.id]
        assert second.provider_id is not None
        mp.set_status(second.provider_id, "authorized")
        resp = await client.post("/v1/billing/sync", headers=_bearer(user.id))

    assert resp.json()["plan"] == "free"
    assert await _premium_until(db_session, user.id) == past


async def test_a_confirmed_charge_gives_a_month_from_the_charge(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    charged = datetime.now(UTC).replace(microsecond=0) - timedelta(days=2)
    mp.set_status(sub.provider_id, "authorized")
    mp.charge(sub.provider_id, at=charged)

    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/sync", headers=_bearer(user.id))

    assert resp.json()["plan"] == "premium"
    assert await _premium_until(db_session, user.id) == charged + timedelta(days=31) + _GRACE


async def test_webhook_authorized_without_a_charge_gives_only_the_grace(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    next_payment = datetime.now(UTC).replace(microsecond=0) + timedelta(days=30)
    mp.set_status(sub.provider_id, "authorized", next_payment_date=next_payment)

    async with _client(db_session, mp, store) as client:
        # El cuerpo miente («cancelled»): no se le cree, se re-pide a la API.
        first = await _webhook(
            client, "subscription_preapproval", sub.provider_id, {"status": "cancelled"}
        )
        second = await _webhook(client, "subscription_preapproval", sub.provider_id)

    assert first.status_code == second.status_code == 200
    [row] = await _subscriptions(db_session, user.id)
    assert row.status is SubscriptionStatus.AUTHORIZED
    assert row.next_payment_date == next_payment
    until = await _premium_until(db_session, user.id)
    assert until is not None
    assert until <= datetime.now(UTC) + _GRACE + _SLACK


async def test_webhook_of_an_approved_payment_extends_from_the_charge(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    mp.set_status(sub.provider_id, "authorized")
    charged = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    mp.add_payment("7777", sub.provider_id, approved=True, at=charged)

    async with _client(db_session, mp, store) as client:
        resp = await _webhook(client, "subscription_authorized_payment", "7777")

    assert resp.status_code == 200
    assert await _premium_until(db_session, user.id) == charged + timedelta(days=31) + _GRACE


async def test_webhook_of_a_rejected_payment_does_not_extend(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    sub.status = SubscriptionStatus.AUTHORIZED  # ya estaba autorizada: sin gracia nueva
    await db_session.flush()
    mp.set_status(sub.provider_id, "authorized")
    mp.add_payment("8888", sub.provider_id, approved=False, at=datetime.now(UTC))

    async with _client(db_session, mp, store) as client:
        resp = await _webhook(client, "subscription_authorized_payment", "8888")

    assert resp.status_code == 200
    assert await _premium_until(db_session, user.id) is None


@pytest.mark.parametrize(
    ("next_payment", "charged_at"),
    [
        (datetime(9999, 12, 31, tzinfo=UTC), datetime(9999, 12, 31, tzinfo=UTC)),
        (datetime(2000, 1, 1, tzinfo=UTC), datetime(2000, 1, 1, tzinfo=UTC)),
    ],
)
async def test_odd_dates_are_ignored_without_errors(
    db_session: AsyncSession,
    store: InMemoryTokenStore,
    mp: FakeMercadoPago,
    next_payment: datetime,
    charged_at: datetime,
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    sub.status = SubscriptionStatus.AUTHORIZED
    await db_session.flush()
    mp.set_status(sub.provider_id, "authorized", next_payment_date=next_payment)
    mp.charge(sub.provider_id, at=charged_at)
    mp.add_payment("9999", sub.provider_id, approved=True, at=charged_at)

    async with _client(db_session, mp, store) as client:
        synced = await client.post("/v1/billing/sync", headers=_bearer(user.id))
        hook = await _webhook(client, "subscription_authorized_payment", "9999")

    assert synced.status_code == hook.status_code == 200
    [row] = await _subscriptions(db_session, user.id)
    assert row.next_payment_date is None
    assert await _premium_until(db_session, user.id) is None


async def test_a_preapproval_of_another_plan_is_not_applied(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    mp.preapprovals[sub.provider_id]["auto_recurring"]["transaction_amount"] = 1
    mp.set_status(sub.provider_id, "authorized")
    mp.charge(sub.provider_id, at=datetime.now(UTC))

    async with _client(db_session, mp, store) as client:
        await client.post("/v1/billing/sync", headers=_bearer(user.id))

    [row] = await _subscriptions(db_session, user.id)
    assert row.status is SubscriptionStatus.PENDING
    assert await _premium_until(db_session, user.id) is None


async def test_a_cancelled_row_without_preapproval_is_never_bound(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session)
    sub = Subscription(user_id=user.id, status=SubscriptionStatus.CANCELLED)
    db_session.add(sub)
    await db_session.flush()
    stray = mp.add(external_reference=str(sub.id), status="authorized")
    mp.charge(stray, at=datetime.now(UTC))

    async with _client(db_session, mp, store) as client:
        resp = await _webhook(client, "subscription_preapproval", stray)

    assert resp.status_code == 200
    [row] = await _subscriptions(db_session, user.id)
    assert row.provider_id is None
    assert await _premium_until(db_session, user.id) is None


async def test_premium_until_never_shrinks_and_cancelled_is_sticky(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    far = datetime(2030, 1, 1, tzinfo=UTC)
    user.premium_until = far  # otorgado por el admin, más lejos que el cobro
    await db_session.flush()
    mp.set_status(sub.provider_id, "cancelled")

    async with _client(db_session, mp, store) as client:
        await _webhook(client, "subscription_preapproval", sub.provider_id)
        # Un preapproval viejo («authorized») aplicado tarde no revive la baja.
        mp.set_status(sub.provider_id, "authorized")
        mp.charge(sub.provider_id, at=datetime.now(UTC))
        await _webhook(client, "subscription_preapproval", sub.provider_id)

    [row] = await _subscriptions(db_session, user.id)
    assert row.status is SubscriptionStatus.CANCELLED
    assert row.cancelled_at is not None
    assert await _premium_until(db_session, user.id) == far


async def test_webhook_of_a_foreign_reference_is_an_ack(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    other = mp.add(external_reference=str(uuid.uuid4()), status="authorized")
    async with _client(db_session, mp, store) as client:
        resp = await _webhook(client, "subscription_preapproval", other)
    assert resp.status_code == 200


async def test_sync_applies_and_answers_like_me(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    next_payment = datetime.now(UTC).replace(microsecond=0) + timedelta(days=30)
    mp.set_status(sub.provider_id, "authorized", next_payment_date=next_payment)
    mp.charge(sub.provider_id, at=datetime.now(UTC))

    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/sync", headers=_bearer(user.id))

    assert resp.status_code == 200
    body = resp.json()
    assert body["plan"] == "premium"
    assert body["subscription"]["status"] == "authorized"
    assert body["subscription"]["cancelled"] is False
    assert body["usage"]["voice_minutes_limit"] == 90
    assert body["premium_usage"] == {"chat_multiplier": 3, "voice_minutes_limit": 90}


async def test_reconcile_applies_without_webhooks(
    db_session: AsyncSession, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    charged = datetime.now(UTC).replace(microsecond=0)
    mp.set_status(sub.provider_id, "authorized")
    mp.charge(sub.provider_id, at=charged)
    # Con el cobro apagado también: lo que ya existe se sigue mirando.
    settings = billing_settings(enabled=False)

    assert await billing_reconcile._live_subscription_ids(session=db_session) == [sub.id]
    applied = await billing_reconcile._async_reconcile_one(
        sub.id, session=db_session, client=mp.client(), settings=settings
    )

    assert applied is True
    assert await _premium_until(db_session, user.id) == charged + timedelta(days=31) + _GRACE


async def test_reconcile_without_credentials_does_nothing(
    db_session: AsyncSession, mp: FakeMercadoPago
) -> None:
    _user, sub = await _pending(db_session, mp)
    applied = await billing_reconcile._async_reconcile_one(
        sub.id,
        session=db_session,
        client=mp.client(),
        settings=billing_settings(enabled=True, mp_access_token=SecretStr("")),
    )
    assert applied is False
    assert mp.requests == []


# ---------------------------------------------------------------------------
# Baja
# ---------------------------------------------------------------------------


async def test_cancel_keeps_the_paid_period(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user, sub = await _pending(db_session, mp)
    assert sub.provider_id is not None
    sub.status = SubscriptionStatus.AUTHORIZED
    until = datetime.now(UTC).replace(microsecond=0) + timedelta(days=20)
    user.premium_until = until
    await db_session.flush()
    mp.set_status(sub.provider_id, "authorized")

    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/cancel", headers=_bearer(user.id))
        again = await client.post("/v1/billing/cancel", headers=_bearer(user.id))

    assert resp.status_code == 204
    assert again.status_code == 404
    assert again.json()["detail"]["code"] == "no_active_subscription"
    [row] = await _subscriptions(db_session, user.id)
    assert row.status is SubscriptionStatus.CANCELLED
    assert row.cancelled_at is not None
    assert mp.preapprovals[sub.provider_id]["status"] == "cancelled"
    assert await _premium_until(db_session, user.id) == until


async def test_cancel_without_subscription_is_404(
    db_session: AsyncSession, store: InMemoryTokenStore, mp: FakeMercadoPago
) -> None:
    user = await _seed_user(db_session)
    async with _client(db_session, mp, store) as client:
        resp = await client.post("/v1/billing/cancel", headers=_bearer(user.id))
    assert resp.status_code == 404
    assert mp.requests == []


# ---------------------------------------------------------------------------
# Borrar la cuenta da de baja en Mercado Pago
# ---------------------------------------------------------------------------

_PASSWORD = "contrasena-sintetica-42"


async def _delete_account(
    db_session: AsyncSession,
    fake: FakeMercadoPago | None,
    store: InMemoryTokenStore,
    user_id: uuid.UUID,
) -> httpx.Response:
    async with _client(db_session, fake, store) as client:
        resp = await client.request(
            "DELETE", "/v1/users/me", headers=_bearer(user_id), json={"password": _PASSWORD}
        )
    app.dependency_overrides.clear()
    return resp


async def _live_account(db_session: AsyncSession, fake: FakeMercadoPago) -> tuple[User, str]:
    user = await _seed_user(db_session, email="borrar@example.com", password=_PASSWORD)
    sub = Subscription(user_id=user.id, status=SubscriptionStatus.AUTHORIZED)
    db_session.add(sub)
    await db_session.flush()
    sub.provider_id = fake.add(external_reference=str(sub.id), status="authorized")
    await db_session.flush()
    return user, sub.provider_id


async def test_deleting_the_account_cancels_at_mercadopago_first(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    """Con el cobro apagado también: alcanza con las credenciales."""
    fake = FakeMercadoPago()
    user, provider_id = await _live_account(db_session, fake)

    resp = await _delete_account(db_session, fake, store, user.id)

    assert resp.status_code == 204
    assert fake.preapprovals[provider_id]["status"] == "cancelled"
    assert await db_session.scalar(select(User.id).where(User.id == user.id)) is None


async def test_deleting_the_account_when_mercadopago_fails_is_503_and_deletes_nothing(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    fake = FakeMercadoPago()
    user, provider_id = await _live_account(db_session, fake)
    fake.fail_with = 503

    resp = await _delete_account(db_session, fake, store, user.id)

    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "billing_cancel_failed"
    assert fake.preapprovals[provider_id]["status"] == "authorized"
    assert await db_session.scalar(select(User.id).where(User.id == user.id)) == user.id


async def test_deleting_the_account_without_credentials_and_a_live_subscription_is_503(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    fake = FakeMercadoPago()
    user, _ = await _live_account(db_session, fake)

    resp = await _delete_account(db_session, None, store, user.id)

    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "billing_cancel_failed"
    assert await db_session.scalar(select(User.id).where(User.id == user.id)) == user.id


async def test_deleting_an_account_without_subscriptions_needs_no_mercadopago(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    user = await _seed_user(db_session, email="sin@example.com", password=_PASSWORD)
    resp = await _delete_account(db_session, None, store, user.id)
    assert resp.status_code == 204


# ---------------------------------------------------------------------------
# Admin: otorgamiento manual
# ---------------------------------------------------------------------------


async def test_admin_grants_and_removes_premium_with_audit(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    admin = await _seed_user(db_session, email="admin@example.com", is_admin=True)
    user = await _seed_user(db_session, email="persona@example.com")
    until = datetime(2027, 1, 16, 12, 0, tzinfo=UTC)

    async with _client(db_session, None, store) as client:
        granted = await client.patch(
            "/v1/admin/users/plan",
            json={"email": "  Persona@Example.com ", "premium_until": until.isoformat()},
            headers=_bearer(admin.id),
        )
        removed = await client.patch(
            "/v1/admin/users/plan",
            json={"email": "persona@example.com", "premium_until": None},
            headers=_bearer(admin.id),
        )
        missing = await client.patch(
            "/v1/admin/users/plan",
            json={"email": "nadie@example.com", "premium_until": None},
            headers=_bearer(admin.id),
        )
    app.dependency_overrides.clear()

    assert granted.status_code == 200
    assert granted.json()["plan"] == "premium"
    assert datetime.fromisoformat(granted.json()["premium_until"]) == until
    assert removed.json() == {"plan": "free", "premium_until": None}
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "user_not_found"
    assert await _premium_until(db_session, user.id) is None

    audits = list(
        await db_session.scalars(
            select(AdminAudit)
            .where(AdminAudit.admin_id == admin.id)
            .order_by(AdminAudit.created_at)
        )
    )
    assert [a.action for a in audits] == ["user.plan.set", "user.plan.set", "user.plan.not_found"]
    assert all(a.target_type == "user" for a in audits)
    assert [a.target_id for a in audits] == [user.id, user.id, None]
    dumped = json.dumps([a.meta for a in audits])
    assert "persona" not in dumped
    assert "nadie" not in dumped


async def test_admin_plan_is_rate_limited(
    db_session: AsyncSession, store: InMemoryTokenStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.core.ratelimit.ADMIN_PLAN_MAX_REQUESTS", 1)
    admin = await _seed_user(db_session, email="admin@example.com", is_admin=True)
    body = {"email": "nadie@example.com", "premium_until": None}
    async with _client(db_session, None, store) as client:
        first = await client.patch("/v1/admin/users/plan", json=body, headers=_bearer(admin.id))
        second = await client.patch("/v1/admin/users/plan", json=body, headers=_bearer(admin.id))
    app.dependency_overrides.clear()
    assert first.status_code == 404
    assert second.status_code == 429


async def test_admin_plan_needs_an_admin(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    user = await _seed_user(db_session, email="persona@example.com")
    async with _client(db_session, None, store) as client:
        resp = await client.patch(
            "/v1/admin/users/plan",
            json={"email": "persona@example.com", "premium_until": None},
            headers=_bearer(user.id),
        )
    app.dependency_overrides.clear()
    assert resp.status_code == 401


async def test_admin_plan_rejects_a_naive_date(
    db_session: AsyncSession, store: InMemoryTokenStore
) -> None:
    admin = await _seed_user(db_session, is_admin=True)
    async with _client(db_session, None, store) as client:
        resp = await client.patch(
            "/v1/admin/users/plan",
            json={"email": "persona@example.com", "premium_until": "2027-01-16T12:00:00"},
            headers=_bearer(admin.id),
        )
    app.dependency_overrides.clear()
    assert resp.status_code == 422
