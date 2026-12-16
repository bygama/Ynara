"""Tests de la entrega de avisos (``app/services/notifications.py``, ADR-042).

Sin red: el ``WebPushSender`` habla con un ``httpx.MockTransport``. Se descifra lo que
llegó al "servicio de push" con la clave privada del navegador, como haría el service
worker, y se revisan los headers de RFC 8030 y RFC 8292.
"""

from __future__ import annotations

import json
import logging

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.core.config import Settings
from app.integrations.web_push import PushOutcome, WebPushSender
from app.integrations.web_push_crypto import (
    b64url_decode,
    b64url_encode,
    public_key_b64,
    topic_for,
)
from app.services.notifications import (
    BODY_MAX_CHARS,
    DeliveryReport,
    NoopNotificationDelivery,
    NotificationDelivery,
    PushMessage,
    WebPushDelivery,
    WebPushTarget,
    clip,
    open_notifier,
)
from tests.integrations.test_web_push_crypto import _decrypt

_ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc:def"
_SUBJECT = "mailto:avisos@example.com"


def _vapid_private() -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    return b64url_encode(key.private_numbers().private_value.to_bytes(32, "big")), public_key_b64(
        key
    )


class _Browser:
    """Una suscripción: la clave privada del navegador y su ``auth``."""

    def __init__(self, endpoint: str = _ENDPOINT) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = b"sixteen-byte-key"
        self.target = WebPushTarget(
            endpoint=endpoint, p256dh=public_key_b64(self.key), auth=b64url_encode(self.auth)
        )

    def read(self, request: httpx.Request) -> dict[str, str]:
        return json.loads(_decrypt(request.content, ua_private=self.key, auth=self.auth))


def _delivery(handler: httpx.MockTransport) -> tuple[WebPushDelivery, httpx.AsyncClient, str]:
    private, public = _vapid_private()
    client = httpx.AsyncClient(transport=handler)
    sender = WebPushSender(client, private_key=private, subject=_SUBJECT)
    return WebPushDelivery(sender), client, public


_MESSAGE = PushMessage(
    title="Recordatorio", body="Llamar a mamá", url="/hoy", tag="reminder:1", urgency="high"
)


async def test_the_push_service_gets_an_encrypted_vapid_signed_request() -> None:
    browser = _Browser()
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(201)

    delivery, client, public = _delivery(httpx.MockTransport(handler))
    async with client:
        report = await delivery.send(targets=[browser.target], message=_MESSAGE)

    assert report == DeliveryReport(sent=1)
    [request] = seen
    assert str(request.url) == _ENDPOINT
    assert b"Llamar" not in request.content  # el servicio de push no lo puede leer
    assert browser.read(request) == {
        "title": "Recordatorio",
        "body": "Llamar a mamá",
        "url": "/hoy",
        "tag": "reminder:1",
    }
    assert request.headers["Content-Encoding"] == "aes128gcm"
    assert request.headers["Content-Type"] == "application/octet-stream"
    assert request.headers["TTL"] == "3600"
    assert request.headers["Urgency"] == "high"
    assert request.headers["Topic"] == topic_for("reminder:1")

    scheme, params = request.headers["Authorization"].split(" ", 1)
    fields = dict(part.split("=", 1) for part in params.split(", "))
    assert scheme == "vapid"
    assert fields["k"] == public
    claims = jwt.decode(
        fields["t"],
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), b64url_decode(public)),
        algorithms=["ES256"],
        audience="https://fcm.googleapis.com",
    )
    assert claims["sub"] == _SUBJECT


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (201, DeliveryReport(sent=1)),
        (404, DeliveryReport(gone=[_ENDPOINT])),
        (410, DeliveryReport(gone=[_ENDPOINT])),
        (429, DeliveryReport(retry=1)),
        (503, DeliveryReport(retry=1)),
        (400, DeliveryReport(failed=1)),
        (403, DeliveryReport(failed=1)),  # p. ej. claves VAPID cambiadas: no se borra
    ],
)
async def test_push_service_status_maps_to_the_report(
    status: int, expected: DeliveryReport
) -> None:
    delivery, client, _ = _delivery(httpx.MockTransport(lambda _r: httpx.Response(status)))
    async with client:
        report = await delivery.send(targets=[_Browser().target], message=_MESSAGE)
    assert report == expected


async def test_a_network_error_is_retryable_and_logs_no_endpoint(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timeout", request=request)

    delivery, client, _ = _delivery(httpx.MockTransport(handler))
    caplog.set_level(logging.DEBUG)
    async with client:
        report = await delivery.send(targets=[_Browser().target], message=_MESSAGE)

    assert report == DeliveryReport(retry=1)
    assert report.only_transient_failures
    assert "fcm.googleapis.com" not in caplog.text
    assert "Llamar" not in caplog.text


async def test_an_endpoint_outside_the_push_services_is_never_called() -> None:
    called: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called.append(request)
        return httpx.Response(201)

    delivery, client, _ = _delivery(httpx.MockTransport(handler))
    async with client:
        report = await delivery.send(
            targets=[_Browser("https://api:8000/v1/health").target], message=_MESSAGE
        )
    assert called == []
    assert report == DeliveryReport(failed=1)


async def test_one_broken_subscription_does_not_stop_the_others() -> None:
    good = _Browser()
    bad = WebPushTarget(endpoint=_ENDPOINT + "x", p256dh="no-es-una-clave", auth="x")
    delivery, client, _ = _delivery(httpx.MockTransport(lambda _r: httpx.Response(201)))
    async with client:
        report = await delivery.send(targets=[bad, good.target], message=_MESSAGE)
    assert report == DeliveryReport(sent=1, gone=[_ENDPOINT + "x"])


async def test_the_vapid_token_is_reused_per_push_service() -> None:
    tokens: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        tokens.append(request.headers["Authorization"])
        return httpx.Response(201)

    delivery, client, _ = _delivery(httpx.MockTransport(handler))
    async with client:
        await delivery.send(targets=[_Browser().target, _Browser().target], message=_MESSAGE)
    assert len(tokens) == 2
    assert tokens[0] == tokens[1]


async def test_sender_reports_retry_on_5xx() -> None:
    private, _ = _vapid_private()
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(500))
    ) as client:
        sender = WebPushSender(client, private_key=private, subject=_SUBJECT)
        browser = _Browser()
        outcome = await sender.send(
            endpoint=_ENDPOINT,
            p256dh=browser.target.p256dh,
            auth=browser.target.auth,
            payload=b"{}",
            tag="t",
            ttl=60,
        )
    assert outcome is PushOutcome.RETRY


async def test_noop_sends_nothing_and_logs_only_the_count(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="app.services.notifications")
    report = await NoopNotificationDelivery().send(targets=[_Browser().target], message=_MESSAGE)
    assert report == DeliveryReport()
    assert "Llamar" not in caplog.text
    assert "fcm" not in caplog.text


def test_both_implementations_satisfy_the_protocol() -> None:
    delivery, _client, _ = _delivery(httpx.MockTransport(lambda _r: httpx.Response(201)))
    assert isinstance(NoopNotificationDelivery(), NotificationDelivery)
    assert isinstance(delivery, NotificationDelivery)


async def test_open_notifier_is_noop_without_vapid_and_web_push_with_it() -> None:
    off = Settings(VAPID_PUBLIC_KEY="", VAPID_PRIVATE_KEY="", VAPID_SUBJECT="")  # type: ignore[call-arg]
    async with open_notifier(off) as notifier:
        assert isinstance(notifier, NoopNotificationDelivery)
    private, public = _vapid_private()
    settings = Settings(  # type: ignore[call-arg]
        VAPID_PUBLIC_KEY=public, VAPID_PRIVATE_KEY=private, VAPID_SUBJECT=_SUBJECT
    )
    async with open_notifier(settings) as notifier:
        assert isinstance(notifier, WebPushDelivery)


def test_message_clips_body_and_title() -> None:
    message = PushMessage(title="t" * 200, body="palabra " * 60, url="/hoy", tag="x")
    assert len(message.body) == BODY_MAX_CHARS
    assert message.body.endswith("…")
    assert len(message.title) == 80
    assert json.loads(message.payload())["body"] == message.body


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("corto", "corto"),
        ("con\nsaltos   y espacios", "con saltos y espacios"),
        ("abcdef", "abc…"),
    ],
)
def test_clip(text: str, expected: str) -> None:
    assert clip(text, 4 if expected.endswith("…") else 160) == expected
