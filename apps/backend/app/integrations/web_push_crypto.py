"""Criptografía de Web Push, sin red (ADR-042).

- **Cifrado del payload** con ``aes128gcm`` (RFC 8291 + RFC 8188): ECDH P-256 con una clave
  efímera por mensaje, HKDF-SHA256 con el ``auth`` de la suscripción, un solo registro de
  ``RECORD_SIZE`` bytes y la clave pública efímera como ``keyid``. El servicio de push del
  navegador transporta el mensaje pero no puede leerlo: solo el navegador suscripto tiene la
  clave privada (``p256dh``) y el ``auth``.
- **VAPID** (RFC 8292): un JWT ES256 firmado con la clave privada del servidor, con
  ``aud`` = origen del endpoint, ``exp`` a 12 h como mucho y ``sub`` = ``VAPID_SUBJECT``.
- ``topic_for`` (el header ``Topic`` a partir del ``tag``) y ``is_push_endpoint`` (la lista
  de servicios de push a los que el servidor acepta mandar: corta el SSRF).

Las claves viajan en base64url sin padding: la pública VAPID y el ``p256dh`` son el punto sin
comprimir de 65 bytes, la privada VAPID el escalar de 32 bytes y el ``auth`` 16 bytes.
"""

from __future__ import annotations

import base64
import hashlib
import os
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

__all__ = [
    "RECORD_SIZE",
    "VAPID_TOKEN_LIFETIME",
    "InvalidKeyError",
    "PayloadTooLargeError",
    "b64url_decode",
    "b64url_encode",
    "encrypt_payload",
    "is_push_endpoint",
    "load_vapid_private_key",
    "public_key_b64",
    "push_origin",
    "topic_for",
    "validate_subscription_keys",
    "vapid_token",
]

# Un solo registro de 4096 bytes (el tamaño que todos los servicios aceptan): el payload de
# un aviso entra holgado.
RECORD_SIZE = 4096
_TAG_LEN = 16
_SALT_LEN = 16
_POINT_LEN = 65
_AUTH_LEN = 16
_PRIVATE_LEN = 32
# Encabezado aes128gcm: salt (16) + rs (4) + idlen (1) + keyid (65) = 86 bytes.
_HEADER_LEN = _SALT_LEN + 4 + 1 + _POINT_LEN
# Lo que cabe de texto: los servicios de push topean el cuerpo ENTERO en 4096 bytes, así
# que se descuentan el encabezado, el tag de GCM y el delimitador 0x02.
_MAX_PLAINTEXT = RECORD_SIZE - _HEADER_LEN - _TAG_LEN - 1
# RFC 8292: el ``exp`` no puede pasar las 24 h; usamos 12 h.
VAPID_TOKEN_LIFETIME = timedelta(hours=12)
# Largo máximo del header ``Topic`` (RFC 8030 §5.4): 32 caracteres del alfabeto base64url.
_TOPIC_BYTES = 24  # 24 bytes -> 32 caracteres base64url, sin padding

# Servicios de push de los navegadores. El servidor solo manda a estos hosts: el endpoint
# lo elige el cliente, y sin la lista sería un SSRF hacia la red interna del VPS.
_PUSH_HOSTS = frozenset(
    {
        "fcm.googleapis.com",  # Chrome, Edge en Android, Brave, Opera, Samsung Internet
        "android.googleapis.com",  # suscripciones viejas de Chrome
        "updates.push.services.mozilla.com",  # Firefox
        "web.push.apple.com",  # Safari (macOS 13+, iOS 16.4+ como app instalada)
    }
)
_PUSH_HOST_SUFFIXES = (
    ".notify.windows.com",  # Edge en Windows (WNS)
    ".push.apple.com",
    ".push.services.mozilla.com",
)


class InvalidKeyError(ValueError):
    """Una clave (VAPID o de la suscripción) no tiene el formato esperado."""


class PayloadTooLargeError(ValueError):
    """El payload no entra en un registro de ``RECORD_SIZE`` bytes."""


def b64url_encode(data: bytes) -> str:
    """base64url sin padding."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(value: str) -> bytes:
    """base64url con o sin padding. ``InvalidKeyError`` si no lo es."""
    text = value.strip()
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (ValueError, TypeError) as exc:
        raise InvalidKeyError("no es base64url") from exc


def load_vapid_private_key(value: str) -> ec.EllipticCurvePrivateKey:
    """La clave privada VAPID desde el escalar de 32 bytes en base64url."""
    raw = b64url_decode(value)
    if len(raw) != _PRIVATE_LEN:
        raise InvalidKeyError("la clave privada VAPID tiene que medir 32 bytes")
    try:
        return ec.derive_private_key(int.from_bytes(raw, "big"), ec.SECP256R1())
    except ValueError as exc:
        raise InvalidKeyError("la clave privada VAPID no es un escalar P-256 válido") from exc


def public_key_b64(private_key: ec.EllipticCurvePrivateKey) -> str:
    """La pública que corresponde a ``private_key``: punto sin comprimir en base64url."""
    return b64url_encode(_public_bytes(private_key.public_key()))


def _public_bytes(public_key: ec.EllipticCurvePublicKey) -> bytes:
    return public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def _load_point(raw: bytes) -> ec.EllipticCurvePublicKey:
    if len(raw) != _POINT_LEN or raw[0] != 0x04:
        raise InvalidKeyError("la clave pública tiene que ser un punto P-256 sin comprimir")
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except ValueError as exc:
        raise InvalidKeyError("la clave pública no está en la curva P-256") from exc


def validate_subscription_keys(p256dh: str, auth: str) -> tuple[bytes, bytes]:
    """Decodifica y valida las claves de una suscripción: ``(p256dh, auth)`` en bytes."""
    ua_public = b64url_decode(p256dh)
    _load_point(ua_public)
    auth_secret = b64url_decode(auth)
    if len(auth_secret) != _AUTH_LEN:
        raise InvalidKeyError("el auth de la suscripción tiene que medir 16 bytes")
    return ua_public, auth_secret


def _hkdf(*, salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def encrypt_payload(
    plaintext: bytes,
    *,
    ua_public: bytes,
    auth_secret: bytes,
    salt: bytes | None = None,
    as_private: ec.EllipticCurvePrivateKey | None = None,
) -> bytes:
    """Cifra ``plaintext`` para una suscripción (RFC 8291, ``aes128gcm``).

    Devuelve el cuerpo del pedido: el header de RFC 8188 (salt, ``rs``, ``idlen`` y la
    clave pública efímera como ``keyid``) seguido del único registro cifrado. ``salt`` y
    ``as_private`` se generan al azar; se inyectan solo para reproducir el vector de prueba
    de la RFC 8291.
    """
    if len(plaintext) > _MAX_PLAINTEXT:
        raise PayloadTooLargeError("el payload no entra en un registro")
    receiver = _load_point(ua_public)
    if len(auth_secret) != _AUTH_LEN:
        raise InvalidKeyError("el auth de la suscripción tiene que medir 16 bytes")
    salt = salt if salt is not None else os.urandom(_SALT_LEN)
    sender = as_private if as_private is not None else ec.generate_private_key(ec.SECP256R1())
    as_public = _public_bytes(sender.public_key())

    ecdh_secret = sender.exchange(ec.ECDH(), receiver)
    key_info = b"WebPush: info\x00" + ua_public + as_public
    ikm = _hkdf(salt=auth_secret, ikm=ecdh_secret, info=key_info, length=32)
    cek = _hkdf(salt=salt, ikm=ikm, info=b"Content-Encoding: aes128gcm\x00", length=16)
    nonce = _hkdf(salt=salt, ikm=ikm, info=b"Content-Encoding: nonce\x00", length=12)

    # Último (y único) registro: el delimitador 0x02 y sin relleno.
    ciphertext = AESGCM(cek).encrypt(nonce, plaintext + b"\x02", None)
    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(as_public)]) + as_public
    return header + ciphertext


def push_origin(endpoint: str) -> str:
    """El ``aud`` del JWT de VAPID: ``https://<host>``, en minúsculas y sin puerto.

    Solo se manda a endpoints https en el 443 (``is_push_endpoint``), así que el origen es
    siempre ``https://<host>``; con el ``netloc`` crudo, un ``:443`` explícito o un host en
    mayúsculas darían un ``aud`` que el servicio de push rechaza.
    """
    host = (urlsplit(endpoint).hostname or "").lower()
    return f"https://{host}"


def is_push_endpoint(endpoint: str) -> bool:
    """``True`` si el endpoint es https a un servicio de push conocido, sin puerto raro."""
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username or parts.password or port not in (None, 443):
        return False
    return host in _PUSH_HOSTS or host.endswith(_PUSH_HOST_SUFFIXES)


def vapid_token(
    *,
    audience: str,
    private_key: ec.EllipticCurvePrivateKey,
    subject: str,
    now: datetime | None = None,
) -> str:
    """El JWT ES256 de VAPID para ``audience`` (el origen del servicio de push)."""
    issued = now or datetime.now(UTC)
    claims = {
        "aud": audience,
        "exp": int((issued + VAPID_TOKEN_LIFETIME).timestamp()),
        "sub": subject,
    }
    return jwt.encode(claims, private_key, algorithm="ES256", headers={"typ": "JWT"})


def topic_for(tag: str) -> str:
    """El header ``Topic`` del aviso: el ``tag`` hasheado, 32 caracteres base64url.

    El servicio de push reemplaza un aviso pendiente con el mismo ``Topic`` (por ejemplo, un
    dispositivo apagado no recibe dos veces el mismo recordatorio). Va hasheado para que el
    servicio no vea ids de Ynara.
    """
    return b64url_encode(hashlib.sha256(tag.encode("utf-8")).digest()[:_TOPIC_BYTES])
