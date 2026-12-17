"""``/v1/billing/*`` sin DB (ADR-043): el cobro apagado y la protección del webhook.

Invariante del cobro apagado (default):

- sin credenciales, checkout, sync, baja y webhook responden 404 ``billing_disabled`` y nadie
  le habla a Mercado Pago;
- con credenciales pero ``BILLING_ENABLED=false``, el checkout sigue en 404 sin llamadas (nadie
  nuevo se suscribe); la baja, el sync y el webhook siguen vivos para las suscripciones que
  ya existen (los flujos contra Postgres están en ``test_billing_integration.py``).

El webhook: rate-limit por IP, firma con ``ts`` reciente (si no, 401 sin llamar a Mercado
Pago), una sola vez por ``x-request-id`` y, con todo eso, se re-pide el recurso a la API y
nunca se usa el cuerpo.

La DB es un stub.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator, Iterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport
from pydantic import SecretStr

from app.api.v1 import billing
from app.core.deps import get_db, get_mercadopago_client, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.main import app
from tests.mercadopago_fakes import FakeMercadoPago, billing_settings, sign

_WEBHOOK = "/v1/billing/webhooks/mercadopago"


@pytest.fixture
def store() -> InMemoryTokenStore:
    return InMemoryTokenStore()


@pytest.fixture
def mp(store: InMemoryTokenStore) -> Iterator[FakeMercadoPago]:
    fake = FakeMercadoPago()
    db = MagicMock()
    db.commit = AsyncMock()

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    app.dependency_overrides[get_mercadopago_client] = fake.client
    yield fake
    app.dependency_overrides.clear()


def _use(monkeypatch: pytest.MonkeyPatch, *, enabled: bool, **updates: Any) -> None:
    settings = billing_settings(enabled=enabled, **updates)
    monkeypatch.setattr(billing, "get_settings", lambda: settings)


def _without_credentials() -> None:
    """Lo que arma el lifespan sin ``MP_ACCESS_TOKEN``: ningún cliente."""
    app.dependency_overrides[get_mercadopago_client] = lambda: None


def _bearer() -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(uuid.uuid4()))}"}


def _signed(data_id: str, request_id: str = "r", ts: str | None = None) -> dict[str, str]:
    return {
        "x-signature": sign(data_id=data_id, request_id=request_id, ts=ts),
        "x-request-id": request_id,
    }


async def _call(method: str, path: str, **kwargs: Any) -> httpx.Response:
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.request(method, path, **kwargs)


@pytest.mark.parametrize(
    ("method", "path", "kwargs"),
    [
        ("POST", "/v1/billing/checkout", {"json": {}}),
        ("POST", "/v1/billing/sync", {}),
        ("POST", "/v1/billing/cancel", {}),
        (
            "POST",
            f"{_WEBHOOK}?type=subscription_preapproval&data.id=abc",
            {"headers": _signed("abc")},
        ),
    ],
)
async def test_without_credentials_everything_is_404_without_calls(
    mp: FakeMercadoPago,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    kwargs: dict[str, Any],
) -> None:
    _use(monkeypatch, enabled=False)
    _without_credentials()
    extra = dict(kwargs)
    headers = {**_bearer(), **extra.pop("headers", {})}
    resp = await _call(method, path, headers=headers, **extra)

    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == "billing_disabled"
    assert mp.requests == []


async def test_billing_off_checkout_is_404_even_with_credentials(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``BILLING_ENABLED`` decide las altas: apagado, nadie nuevo se suscribe."""
    _use(monkeypatch, enabled=False)
    resp = await _call("POST", "/v1/billing/checkout", headers=_bearer(), json={})
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == "billing_disabled"
    assert mp.requests == []


async def test_billing_on_without_a_client_is_404(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    _without_credentials()
    resp = await _call("POST", "/v1/billing/checkout", headers=_bearer(), json={})
    assert resp.status_code == 404


async def test_webhook_without_a_secret_is_404(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True, mp_webhook_secret=SecretStr(""))
    resp = await _call("POST", f"{_WEBHOOK}?data.id=abc", headers=_signed("abc"))
    assert resp.status_code == 404
    assert mp.requests == []


async def test_routes_need_a_session(mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch) -> None:
    _use(monkeypatch, enabled=True)
    for path in ("/v1/billing/checkout", "/v1/billing/sync", "/v1/billing/cancel"):
        assert (await _call("POST", path, json={})).status_code == 401
    assert (await _call("GET", "/v1/billing/me")).status_code == 401
    assert mp.requests == []


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"x-signature": "ts=1,v1=00", "x-request-id": "r"},
        # Firmado para otro id.
        _signed("otro"),
        # Firmado bien pero viejo: un reenvío de una notificación capturada.
        _signed("abc", ts=str(int(time.time()) - 600)),
        # Igual, con el ``ts`` en milisegundos.
        _signed("abc", ts=str((int(time.time()) - 600) * 1000)),
    ],
)
async def test_webhook_with_a_bad_signature_is_401(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch, headers: dict[str, str]
) -> None:
    _use(monkeypatch, enabled=True)
    resp = await _call(
        "POST",
        f"{_WEBHOOK}?type=subscription_preapproval&data.id=abc",
        headers=headers,
        json={"type": "subscription_preapproval", "data": {"id": "abc"}},
    )
    assert resp.status_code == 401
    assert resp.json()["detail"]["code"] == "invalid_signature"
    assert mp.requests == []


async def test_webhook_in_milliseconds_is_accepted(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    resp = await _call(
        "POST",
        f"{_WEBHOOK}?type=subscription_preapproval&data.id=abc",
        headers=_signed("abc", ts=str(int(time.time() * 1000))),
    )
    assert resp.status_code == 200


async def test_webhook_is_rate_limited_per_ip(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    monkeypatch.setattr("app.core.ratelimit.BILLING_WEBHOOK_MAX_REQUESTS", 2)
    codes = [(await _call("POST", f"{_WEBHOOK}?data.id=abc")).status_code for _ in range(3)]
    assert codes == [401, 401, 429]
    assert mp.requests == []


async def test_signed_webhook_of_another_topic_is_an_ack_without_calls(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    resp = await _call("POST", f"{_WEBHOOK}?type=payment&data.id=123", headers=_signed("123"))
    assert resp.status_code == 200
    assert mp.requests == []


async def test_signed_webhook_with_an_odd_id_is_an_ack_without_calls(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    data_id = "../users"
    resp = await _call(
        "POST",
        _WEBHOOK,
        params={"type": "subscription_preapproval", "data.id": data_id},
        headers=_signed(data_id),
    )
    assert resp.status_code == 200
    assert mp.requests == []


async def test_signed_webhook_of_an_unknown_preapproval_is_an_ack(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con firma válida, un id que Mercado Pago no conoce para esta cuenta: 200 sin cambios.

    El cuerpo dice ``authorized`` y no importa: se re-pide a la API.
    """
    _use(monkeypatch, enabled=True)
    resp = await _call(
        "POST",
        f"{_WEBHOOK}?type=subscription_preapproval&data.id=abc",
        headers=_signed("abc"),
        json={"type": "subscription_preapproval", "status": "authorized"},
    )
    assert resp.status_code == 200
    [request] = mp.requests
    assert (request.method, request.url.path) == ("GET", "/preapproval/abc")


async def test_a_repeated_request_id_is_an_ack_without_calls(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    _use(monkeypatch, enabled=True)
    url = f"{_WEBHOOK}?type=subscription_preapproval&data.id=abc"
    first = await _call("POST", url, headers=_signed("abc", request_id="req-1"))
    again = await _call("POST", url, headers=_signed("abc", request_id="req-1"))
    other = await _call("POST", url, headers=_signed("abc", request_id="req-2"))
    assert first.status_code == again.status_code == other.status_code == 200
    assert len(mp.requests) == 2  # la repetida no le habló a Mercado Pago


async def test_signed_webhook_when_mercadopago_is_down_is_503_and_can_be_retried(
    mp: FakeMercadoPago, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un error transitorio al re-pedir: 503, así Mercado Pago reintenta la notificación, y
    el reintento (mismo ``x-request-id``) se procesa."""
    _use(monkeypatch, enabled=True)
    mp.fail_with = 503
    url = f"{_WEBHOOK}?data.id=abc"
    body = {"type": "subscription_preapproval"}
    resp = await _call("POST", url, headers=_signed("abc", request_id="req-9"), json=body)
    retry = await _call("POST", url, headers=_signed("abc", request_id="req-9"), json=body)

    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "billing_provider_unavailable"
    assert retry.status_code == 200
    assert len(mp.requests) == 2
