"""Tests de la criptografía de Web Push (``app/integrations/web_push_crypto.py``, ADR-042).

El cifrado se prueba contra el vector de la RFC 8291 (§5, byte a byte) y, con claves al
azar, descifrándolo del lado del receptor con su clave privada, como haría el navegador.
"""

from __future__ import annotations

from datetime import UTC, datetime

import jwt
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.integrations.web_push_crypto import (
    RECORD_SIZE,
    InvalidKeyError,
    PayloadTooLargeError,
    b64url_decode,
    b64url_encode,
    encrypt_payload,
    is_push_endpoint,
    load_vapid_private_key,
    public_key_b64,
    push_origin,
    topic_for,
    validate_subscription_keys,
    vapid_token,
)

# RFC 8291 §5 (ejemplo de cifrado).
_PLAINTEXT = b"When I grow up, I want to be a watermelon"
_AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"
_UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"
_UA_PUBLIC = (
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
)
_AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
_SALT = "DGv6ra1nlYgDCS1FRnbzlw"
_EXPECTED = (
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWA"
    "mS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSx"
    "sj_Qulcy4a-fN"
)


def _hkdf(*, salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def _decrypt(body: bytes, *, ua_private: ec.EllipticCurvePrivateKey, auth: bytes) -> bytes:
    """Lo que hace el navegador al recibir el aviso (RFC 8291 del lado del receptor)."""
    salt, rs, idlen = body[:16], int.from_bytes(body[16:20], "big"), body[20]
    as_public = body[21 : 21 + idlen]
    ciphertext = body[21 + idlen :]
    assert rs == RECORD_SIZE
    sender = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_public)
    ua_public = b64url_decode(public_key_b64(ua_private))
    ecdh = ua_private.exchange(ec.ECDH(), sender)
    ikm = _hkdf(salt=auth, ikm=ecdh, info=b"WebPush: info\x00" + ua_public + as_public, length=32)
    cek = _hkdf(salt=salt, ikm=ikm, info=b"Content-Encoding: aes128gcm\x00", length=16)
    nonce = _hkdf(salt=salt, ikm=ikm, info=b"Content-Encoding: nonce\x00", length=12)
    padded = AESGCM(cek).decrypt(nonce, ciphertext, None)
    assert padded.endswith(b"\x02")
    return padded[:-1]


def test_matches_the_rfc_8291_example_byte_for_byte() -> None:
    body = encrypt_payload(
        _PLAINTEXT,
        ua_public=b64url_decode(_UA_PUBLIC),
        auth_secret=b64url_decode(_AUTH),
        salt=b64url_decode(_SALT),
        as_private=load_vapid_private_key(_AS_PRIVATE),
    )
    assert b64url_encode(body) == _EXPECTED


def test_the_rfc_example_decrypts_with_the_receiver_key() -> None:
    plaintext = _decrypt(
        b64url_decode(_EXPECTED),
        ua_private=load_vapid_private_key(_UA_PRIVATE),
        auth=b64url_decode(_AUTH),
    )
    assert plaintext == _PLAINTEXT


def test_random_keys_round_trip_and_each_message_is_different() -> None:
    receiver = ec.generate_private_key(ec.SECP256R1())
    auth = b"0123456789abcdef"
    ua_public = b64url_decode(public_key_b64(receiver))
    message = '{"title": "Recordatorio", "body": "Llamar a mamá"}'.encode()

    first = encrypt_payload(message, ua_public=ua_public, auth_secret=auth)
    second = encrypt_payload(message, ua_public=ua_public, auth_secret=auth)

    assert first != second  # salt y clave efímera nuevas en cada mensaje
    assert message not in first
    assert _decrypt(first, ua_private=receiver, auth=auth) == message
    assert _decrypt(second, ua_private=receiver, auth=auth) == message


def test_a_payload_that_does_not_fit_one_record_is_rejected() -> None:
    receiver = ec.generate_private_key(ec.SECP256R1())
    with pytest.raises(PayloadTooLargeError):
        encrypt_payload(
            b"x" * RECORD_SIZE,
            ua_public=b64url_decode(public_key_b64(receiver)),
            auth_secret=b"0123456789abcdef",
        )


def test_the_largest_payload_keeps_the_whole_body_within_4096_bytes() -> None:
    """Encabezado (86) + texto + 0x02 + tag (16) no pasa los 4096 que aceptan los servicios."""
    receiver = ec.generate_private_key(ec.SECP256R1())
    ua_public = b64url_decode(public_key_b64(receiver))
    largest = RECORD_SIZE - 86 - 16 - 1

    body = encrypt_payload(b"x" * largest, ua_public=ua_public, auth_secret=b"0123456789abcdef")

    assert len(body) == RECORD_SIZE
    with pytest.raises(PayloadTooLargeError):
        encrypt_payload(b"x" * (largest + 1), ua_public=ua_public, auth_secret=b"0123456789abcdef")


@pytest.mark.parametrize(
    ("p256dh", "auth"),
    [
        ("AAAA", _AUTH),  # punto corto
        (_UA_PUBLIC, "AAAA"),  # auth corto
        ("B" + "A" * 86, _AUTH),  # 65 bytes que no están en la curva
        ("@@@", _AUTH),
    ],
)
def test_invalid_subscription_keys_are_rejected(p256dh: str, auth: str) -> None:
    with pytest.raises(InvalidKeyError):
        validate_subscription_keys(p256dh, auth)


def test_valid_subscription_keys_pass() -> None:
    ua_public, auth = validate_subscription_keys(_UA_PUBLIC, _AUTH)
    assert len(ua_public) == 65
    assert len(auth) == 16


def test_vapid_private_key_must_be_a_32_byte_scalar() -> None:
    with pytest.raises(InvalidKeyError):
        load_vapid_private_key(b64url_encode(b"\x01" * 31))
    with pytest.raises(InvalidKeyError):
        load_vapid_private_key(b64url_encode(b"\x00" * 32))


def test_vapid_token_is_es256_with_audience_exp_and_subject() -> None:
    private = load_vapid_private_key(_AS_PRIVATE)
    now = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
    token = vapid_token(
        audience="https://fcm.googleapis.com",
        private_key=private,
        subject="mailto:avisos@example.com",
        now=now,
    )

    assert jwt.get_unverified_header(token) == {"alg": "ES256", "typ": "JWT"}
    claims = jwt.decode(
        token,
        private.public_key(),
        algorithms=["ES256"],
        audience="https://fcm.googleapis.com",
        options={"verify_exp": False},
    )
    assert claims["sub"] == "mailto:avisos@example.com"
    assert claims["exp"] - int(now.timestamp()) == 12 * 3600


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://fcm.googleapis.com/fcm/send/abc:def",
        "https://fcm.googleapis.com:443/fcm/send/abc",
        "https://FCM.GoogleAPIs.com/fcm/send/abc",
    ],
)
def test_push_origin_is_the_vapid_audience(endpoint: str) -> None:
    """El ``aud`` es ``https://<host>`` en minúsculas y sin puerto."""
    assert push_origin(endpoint) == "https://fcm.googleapis.com"


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://fcm.googleapis.com/fcm/send/abc",
        "https://updates.push.services.mozilla.com/wpush/v2/abc",
        "https://web.push.apple.com/QK1abc",
        "https://wns2-par02p.notify.windows.com/w/?token=abc",
        "https://fcm.googleapis.com:443/fcm/send/abc",
        "https://android.googleapis.com/gcm/send/abc",
        "https://api.push.apple.com/3/device/abc",
        "https://autopush.prod.push.services.mozilla.com/wpush/v2/abc",
    ],
)
def test_known_push_services_are_allowed(endpoint: str) -> None:
    assert is_push_endpoint(endpoint)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://fcm.googleapis.com/fcm/send/abc",  # sin TLS
        "https://localhost/push",
        "https://api:8000/v1/health",  # la red interna de Coolify
        "https://169.254.169.254/latest/meta-data",
        "https://fcm.googleapis.com:8443/fcm/send/abc",
        "https://user:pass@fcm.googleapis.com/fcm/send/abc",
        "https://evil.com/fcm.googleapis.com",
        "https://fcm.googleapis.com.evil.com/x",
        "https://notify.windows.com.evil.com/x",
        "no es una url",
    ],
)
def test_other_hosts_are_rejected(endpoint: str) -> None:
    assert not is_push_endpoint(endpoint)


def test_topic_is_32_base64url_chars_and_stable() -> None:
    topic = topic_for("reminder:0b5b0f1e-8a7f-4f43-9d6b-0f2a1c4c3e21")
    assert len(topic) == 32
    assert set(topic) <= set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
    assert topic == topic_for("reminder:0b5b0f1e-8a7f-4f43-9d6b-0f2a1c4c3e21")
    assert topic != topic_for("reminder:otro")
