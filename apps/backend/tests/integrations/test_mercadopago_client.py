"""Cliente de Mercado Pago y firma del webhook (ADR-043). Unit, sin red.

Mercado Pago se simula con ``httpx.MockTransport``. La firma se prueba con vectores
propios calculados acá con ``hmac`` (el formato del manifest no está en la doc oficial de
Suscripciones; ver ADR-043 D5). Datos sintéticos.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import httpx
import pytest

from app.integrations.mercadopago import (
    AuthorizedPayment,
    MercadoPagoClient,
    MercadoPagoNotFoundError,
    MercadoPagoRejectedError,
    MercadoPagoUnavailableError,
    is_valid_resource_id,
    verify_webhook_signature,
)

_TOKEN = "TEST-token-sintetico"  # token de mentira
_BASE = "https://api.mercadopago.test"
_PREAPPROVAL_ID = "2c9380848f1a2b3c4d5e6f7a8b9c0d1e"
_REF = "0b6f8c1e-3d2a-4e5f-9a7b-1c2d3e4f5a6b"


def _client(handler: Callable[[httpx.Request], httpx.Response]) -> MercadoPagoClient:
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return MercadoPagoClient(http, access_token=_TOKEN, base_url=_BASE)


def _preapproval(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "id": _PREAPPROVAL_ID,
        "status": "pending",
        "external_reference": _REF,
        "next_payment_date": "2027-01-16T10:00:00.000-04:00",
        "init_point": "https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=x",
        "payer_email": "pagador@example.com",
    }
    body.update(overrides)
    return body


async def test_create_preapproval_sends_the_contract_body() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(201, json=_preapproval())

    client = _client(handler)
    result = await client.create_preapproval(
        external_reference=_REF,
        payer_email="pagador@example.com",
        amount_ars=6900,
        back_url="https://app.ynara.test/tu?plan=vuelta",
        reason="Ynara Premium",
    )

    [request] = seen
    assert request.method == "POST"
    assert str(request.url) == f"{_BASE}/preapproval"
    assert request.headers["Authorization"] == f"Bearer {_TOKEN}"
    assert request.headers["X-Idempotency-Key"] == _REF
    assert json.loads(request.content) == {
        "reason": "Ynara Premium",
        "external_reference": _REF,
        "payer_email": "pagador@example.com",
        "auto_recurring": {
            "frequency": 1,
            "frequency_type": "months",
            "transaction_amount": 6900,
            "currency_id": "ARS",
        },
        "back_url": "https://app.ynara.test/tu?plan=vuelta",
        "status": "pending",
    }
    assert result.id == _PREAPPROVAL_ID
    assert result.status == "pending"
    assert result.external_reference == _REF
    assert result.init_point is not None and result.init_point.startswith("https://")
    assert result.next_payment_date == datetime(
        2027, 1, 16, 10, 0, tzinfo=timezone(timedelta(hours=-4))
    )
    # El mail no se guarda en lo que se devuelve.
    assert "pagador" not in repr(result)


async def test_get_and_cancel_hit_the_preapproval_path() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        status = "cancelled" if request.method == "PUT" else "authorized"
        return httpx.Response(200, json=_preapproval(status=status))

    client = _client(handler)
    got = await client.get_preapproval(_PREAPPROVAL_ID)
    cancelled = await client.cancel_preapproval(_PREAPPROVAL_ID)

    assert [(r.method, r.url.path) for r in seen] == [
        ("GET", f"/preapproval/{_PREAPPROVAL_ID}"),
        ("PUT", f"/preapproval/{_PREAPPROVAL_ID}"),
    ]
    assert json.loads(seen[1].content) == {"status": "cancelled"}
    assert got.status == "authorized"
    assert cancelled.status == "cancelled"


async def test_authorized_payment_gives_its_preapproval_and_whether_it_was_approved() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/authorized_payments/123456"
        return httpx.Response(
            200,
            json={
                "id": 123456,
                "preapproval_id": _PREAPPROVAL_ID,
                "status": "processed",
                "debit_date": "2026-12-16T10:00:00.000-03:00",
                "payment": {"id": 99, "status": "approved"},
            },
        )

    assert await _client(handler).get_authorized_payment("123456") == AuthorizedPayment(
        preapproval_id=_PREAPPROVAL_ID,
        approved=True,
        charged_at=datetime(2026, 12, 16, 13, 0, tzinfo=UTC),
    )


@pytest.mark.parametrize(
    "extra",
    [
        {},  # sin el pago
        {"payment": {"status": "rejected"}},
        {"payment": "approved"},  # forma rara
        {"status": "approved"},  # el estado de arriba no es el del pago
    ],
)
async def test_authorized_payment_is_approved_only_with_an_approved_payment(
    extra: dict[str, object],
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": 1, "preapproval_id": _PREAPPROVAL_ID, **extra})

    payment = await _client(handler).get_authorized_payment("1")
    assert payment is not None
    assert payment.approved is False


async def test_authorized_payment_without_preapproval_is_none() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": 1, "preapproval_id": "../x"})

    assert await _client(handler).get_authorized_payment("1") is None


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (500, MercadoPagoUnavailableError),
        (503, MercadoPagoUnavailableError),
        (429, MercadoPagoUnavailableError),
        (404, MercadoPagoNotFoundError),
        (401, MercadoPagoRejectedError),
        (400, MercadoPagoRejectedError),
        (302, MercadoPagoRejectedError),
    ],
)
async def test_status_codes_map_to_stable_errors(status: int, error: type[Exception]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status,
            json={"message": "payer_email pagador@example.com inválido"},
            headers={"Location": "https://otro.test/"},
        )

    with pytest.raises(error) as excinfo:
        await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    # El mensaje es solo el código: ni el texto de Mercado Pago ni el mail.
    assert "pagador" not in str(excinfo.value)
    assert str(excinfo.value) == excinfo.value.code  # type: ignore[attr-defined]


async def test_redirects_are_not_followed() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(307, headers={"Location": f"{_BASE}/otra"})

    with pytest.raises(MercadoPagoRejectedError):
        await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert len(seen) == 1


async def test_transport_error_is_unavailable_and_logs_only_the_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timeout hacia " + _TOKEN)

    with (
        caplog.at_level(logging.WARNING, logger="app.integrations.mercadopago"),
        pytest.raises(MercadoPagoUnavailableError),
    ):
        await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert "ConnectTimeout" in caplog.text
    assert _TOKEN not in caplog.text


@pytest.mark.parametrize(
    "body",
    [
        [],
        {"status": "pending"},
        {"id": "../../users", "status": "pending"},
    ],
)
async def test_unreadable_preapproval_is_rejected(body: object) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    with pytest.raises(MercadoPagoRejectedError):
        await _client(handler).get_preapproval(_PREAPPROVAL_ID)


async def test_missing_or_odd_fields_are_none() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "id": _PREAPPROVAL_ID,
                "status": 3,
                "next_payment_date": "2027-01-16T10:00:00",  # sin huso
                "init_point": "http://inseguro.test/",
            },
        )

    result = await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert result.external_reference is None
    assert result.next_payment_date is None
    assert result.init_point is None
    assert result.amount is None
    assert result.charged_quantity is None
    assert result.last_charged_date is None


async def test_plan_and_charge_fields_are_read() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=_preapproval(
                auto_recurring={
                    "frequency": 1,
                    "frequency_type": "months",
                    "transaction_amount": 6900.0,
                    "currency_id": "ARS",
                },
                summarized={
                    "charged_quantity": 2,
                    "last_charged_date": "2026-12-16T10:00:00.000-03:00",
                },
            ),
        )

    result = await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert result.amount == Decimal(6900)
    assert (result.currency_id, result.frequency, result.frequency_type) == ("ARS", 1, "months")
    assert result.charged_quantity == 2
    assert result.last_charged_date == datetime(2026, 12, 16, 13, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    "fields",
    [
        {"auto_recurring": "6900"},
        {"auto_recurring": {"transaction_amount": "NaN", "frequency": True}},
        {"auto_recurring": {"transaction_amount": [1]}, "summarized": {"charged_quantity": "2"}},
        {"summarized": {"charged_quantity": 1.5, "last_charged_date": 12}},
    ],
)
async def test_odd_plan_and_charge_fields_are_none(fields: dict[str, object]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_preapproval(**fields))

    result = await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert result.amount is None
    assert result.frequency is None
    assert result.charged_quantity is None
    assert result.last_charged_date is None


@pytest.mark.parametrize(
    ("url", "kept"),
    [
        ("https://www.mercadopago.com.ar/subscriptions/checkout?x=1", True),
        ("https://sandbox.mercadopago.com.ar/subscriptions/checkout", True),
        ("https://www.mercadopago.com/checkout", True),
        ("https://auth.mercadolibre.com/x", True),
        ("https://mercadopago.com.ar.evil.test/x", False),
        ("https://evilmercadopago.com.ar/x", False),
        ("https://user:pass@www.mercadopago.com.ar/x", False),
        ("http://www.mercadopago.com.ar/x", False),
        ("javascript:alert(1)", False),
    ],
)
async def test_init_point_only_on_mercadopago_hosts(url: str, kept: bool) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_preapproval(init_point=url))

    result = await _client(handler).get_preapproval(_PREAPPROVAL_ID)
    assert (result.init_point == url) is kept


@pytest.mark.parametrize("bad_id", ["", "../preapproval", "a/b", "x" * 65, "id con espacio"])
async def test_invalid_ids_never_reach_the_network(bad_id: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no tenía que llamar")

    client = _client(handler)
    assert not is_valid_resource_id(bad_id)
    with pytest.raises(MercadoPagoNotFoundError):
        await client.get_preapproval(bad_id)
    with pytest.raises(MercadoPagoNotFoundError):
        await client.cancel_preapproval(bad_id)
    with pytest.raises(MercadoPagoNotFoundError):
        await client.get_authorized_payment(bad_id)


# ---------- firma del webhook ----------

_SECRET = "clave-secreta-sintetica"  # secreto de mentira


def _sign(manifest: str, secret: str = _SECRET) -> str:
    return hmac.new(secret.encode(), manifest.encode(), hashlib.sha256).hexdigest()


def test_signature_vector_with_every_part() -> None:
    manifest = "id:abc123;request-id:req-1;ts:1700000000;"
    signature = f"ts=1700000000,v1={_sign(manifest)}"
    assert verify_webhook_signature(
        secret=_SECRET, x_signature=signature, x_request_id="req-1", data_id="ABC123"
    )


def test_signature_vector_known_value() -> None:
    """Vector fijo (HMAC-SHA256 del manifest con la clave de mentira): si cambia el armado
    del manifest, deja de validar. El ``data.id`` va en minúsculas y ``v1`` se acepta en
    mayúsculas; los espacios alrededor de cada parte se ignoran."""
    v1 = "d557a6b938eb55718fe25c218bc5846d10b08a401d5a31e854c64387bd55de4a"
    assert verify_webhook_signature(
        secret=_SECRET,
        x_signature=f" ts=1700000000 , v1={v1.upper()} ",
        x_request_id="req-1",
        data_id="ABC123",
    )


def test_signature_omits_the_missing_parts() -> None:
    only_ts = f"ts=1700000000,v1={_sign('ts:1700000000;')}"
    assert verify_webhook_signature(
        secret=_SECRET, x_signature=only_ts, x_request_id=None, data_id=None
    )
    no_request_id = f"ts=5,v1={_sign('id:9;ts:5;')}"
    assert verify_webhook_signature(
        secret=_SECRET, x_signature=no_request_id, x_request_id=None, data_id="9"
    )


@pytest.mark.parametrize(
    ("secret", "signature", "request_id", "data_id"),
    [
        ("otra-clave", "ts=1,v1={good}", "r", "1"),  # otra clave
        (_SECRET, "ts=2,v1={good}", "r", "1"),  # otro ts
        (_SECRET, "ts=1,v1={good}", "otro", "1"),  # otro request id
        (_SECRET, "ts=1,v1={good}", "r", "2"),  # otro id
        (_SECRET, "v1={good}", "r", "1"),  # sin ts
        (_SECRET, "ts=1", "r", "1"),  # sin v1
        (_SECRET, "", "r", "1"),  # header vacío
        ("", "ts=1,v1={good}", "r", "1"),  # sin secreto configurado
        (_SECRET, "ts=1,v1=ñandú", "r", "1"),  # no ASCII: inválida, no excepción
    ],
)
def test_invalid_signatures(secret: str, signature: str, request_id: str, data_id: str) -> None:
    good = _sign("id:1;request-id:r;ts:1;")
    assert not verify_webhook_signature(
        secret=secret,
        x_signature=signature.format(good=good),
        x_request_id=request_id,
        data_id=data_id,
    )


def test_missing_header_is_invalid() -> None:
    assert not verify_webhook_signature(
        secret=_SECRET, x_signature=None, x_request_id="r", data_id="1"
    )


@pytest.mark.parametrize(
    ("ts", "valid"),
    [
        ("1700000000", True),  # en el momento
        ("1700000299", True),  # dentro de los 5 minutos
        ("1699999701", True),
        ("1700000301", False),  # del futuro, más de 5 minutos
        ("1699999699", False),  # viejo: un reenvío
        ("1700000000123", True),  # en milisegundos
        ("1699999000000", False),  # milisegundos, viejo
        ("abc", False),
        ("-1700000000", False),
    ],
)
def test_signature_ts_has_to_be_recent(ts: str, valid: bool) -> None:
    now = datetime.fromtimestamp(1_700_000_000, tz=UTC)
    signature = f"ts={ts},v1={_sign(f'id:1;request-id:r;ts:{ts};')}"
    assert (
        verify_webhook_signature(
            secret=_SECRET, x_signature=signature, x_request_id="r", data_id="1", now=now
        )
        is valid
    )
