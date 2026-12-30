"""Verificador del ID token de Google (ADR-032 D1), sin red (UNIT).

Las claves de Google se simulan con un par RSA generado en el test y un JWKS servido por
``httpx.MockTransport``. Todo con datos sintéticos.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import time
from collections.abc import Callable
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from app.core.google_id_token import (
    GOOGLE_CERTS_URL,
    GoogleIdTokenVerifier,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
    keys_max_age,
)

CLIENT_ID = "cliente-sintetico.apps.googleusercontent.com"


def _rsa_key() -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


KEY_A = _rsa_key()
KEY_B = _rsa_key()


def _jwk(key: rsa.RSAPrivateKey, kid: str, **extra: str) -> dict[str, Any]:
    data = RSAAlgorithm.to_jwk(key.public_key(), as_dict=True)
    return {**data, "kid": kid, "alg": "RS256", "use": "sig", **extra}


def _claims(**overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    claims: dict[str, Any] = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "sub": "1234567890",
        "email": "persona.sintetica@gmail.com",
        "email_verified": True,
        "iat": now,
        "exp": now + 3600,
        "jti": "jti-sintetico-1",
    }
    claims.update(overrides)
    return {k: v for k, v in claims.items() if v is not _DROP}


_DROP = object()


def _token(key: rsa.RSAPrivateKey = KEY_A, kid: str | None = "kid-a", **overrides: Any) -> str:
    headers = {"kid": kid} if kid is not None else {}
    return jwt.encode(_claims(**overrides), key, algorithm="RS256", headers=headers)


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class _Google:
    """JWKS de Google simulado: cuenta los pedidos y puede fallar o cambiar las claves."""

    def __init__(self, keys: list[dict[str, Any]], *, cache_control: str = "max-age=3600"):
        self.keys = keys
        self.cache_control = cache_control
        self.calls = 0
        self.fail = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == GOOGLE_CERTS_URL
        self.calls += 1
        if self.fail:
            return httpx.Response(503)
        return httpx.Response(
            200, json={"keys": self.keys}, headers={"Cache-Control": self.cache_control}
        )


def _verifier(google: _Google, clock: Callable[[], float] | None = None) -> GoogleIdTokenVerifier:
    http = httpx.AsyncClient(transport=httpx.MockTransport(google.handler))
    return GoogleIdTokenVerifier(CLIENT_ID, http, monotonic=clock or _Clock())


# ---------- camino feliz ----------


async def test_token_valido_devuelve_la_identidad() -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))

    identity = await verifier.verify(_token(hd="escuela.edu.ar", nonce="nonce-1"))

    assert identity.sub == "1234567890"
    assert identity.email == "persona.sintetica@gmail.com"
    assert identity.hd == "escuela.edu.ar"
    assert identity.jti == "jti-sintetico-1"
    assert identity.nonce == "nonce-1"
    assert isinstance(identity.exp, int)


async def test_acepta_el_emisor_sin_https() -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    identity = await verifier.verify(_token(iss="accounts.google.com"))
    assert identity.hd is None
    assert identity.nonce is None


async def test_vencido_dentro_del_margen_de_reloj_vale() -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    now = int(time.time())
    assert await verifier.verify(_token(iat=now - 3600, exp=now - 30))


# ---------- tokens inválidos ----------


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "otro-cliente.apps.googleusercontent.com"},
        {"aud": [CLIENT_ID, "otro-cliente"]},
        {"iss": "https://evil.example.com"},
        {"exp": int(time.time()) - 120},
        # Un día y no minutos: la hora se toma al juntar los tests, que pueden correr mucho después.
        {"iat": int(time.time()) + 86_400},
        {"email_verified": "true"},
        {"email_verified": False},
        {"email_verified": _DROP},
        {"email": _DROP},
        {"email": ""},
        {"sub": _DROP},
        {"sub": "x" * 256},
        {"jti": _DROP},
        {"exp": _DROP},
        {"iat": _DROP},
        {"hd": 123},
        {"nonce": ""},
    ],
    ids=[
        "aud-otro",
        "aud-lista",
        "iss-otro",
        "vencido",
        "iat-futuro",
        "email_verified-string",
        "email_verified-false",
        "sin-email_verified",
        "sin-email",
        "email-vacio",
        "sin-sub",
        "sub-largo",
        "sin-jti",
        "sin-exp",
        "sin-iat",
        "hd-no-string",
        "nonce-vacio",
    ],
)
async def test_claims_invalidos_dan_token_invalido(overrides: dict[str, Any]) -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(**overrides))


async def test_firma_de_otra_clave_es_invalida() -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(key=KEY_B, kid="kid-a"))


async def test_sin_kid_es_invalido_sin_bajar_claves() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")])
    verifier = _verifier(google)
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(kid=None))
    assert google.calls == 0


def _b64(data: dict[str, Any]) -> str:
    raw = json.dumps(data, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


async def test_alg_none_es_invalido() -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    token = f"{_b64({'alg': 'none', 'kid': 'kid-a'})}.{_b64(_claims())}."
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(token)


async def test_hs256_firmado_con_la_clave_publica_es_invalido() -> None:
    """Confusión de algoritmos: un HS256 con la clave pública como secret no pasa."""
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    # Armado a mano: PyJWT ya no deja firmar HS256 con algo que parece una clave pública.
    secret = RSAAlgorithm.to_jwk(KEY_A.public_key()).encode()
    signing_input = f"{_b64({'alg': 'HS256', 'kid': 'kid-a'})}.{_b64(_claims())}"
    signature = hmac.new(secret, signing_input.encode(), hashlib.sha256).digest()
    token = f"{signing_input}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode()}"
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(token)


@pytest.mark.parametrize(
    "credential",
    ["", "no-es-un-jwt", "a.b.c", "x" * 9000, "\ud800.a.b", "ñ.a.b"],
    ids=["vacio", "sin-puntos", "segmentos-basura", "largo", "surrogate", "no-ascii"],
)
async def test_basura_es_invalida(credential: str) -> None:
    verifier = _verifier(_Google([_jwk(KEY_A, "kid-a")]))
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(credential)


# ---------- claves de Google ----------


async def test_las_claves_se_cachean() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")])
    verifier = _verifier(google)
    await verifier.verify(_token())
    await verifier.verify(_token(jti="otro"))
    assert google.calls == 1


async def test_las_claves_vencidas_se_vuelven_a_bajar() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")], cache_control="public, max-age=300")
    clock = _Clock()
    verifier = _verifier(google, clock)
    await verifier.verify(_token())
    clock.now += 301
    await verifier.verify(_token())
    assert google.calls == 2


async def test_kid_nuevo_vuelve_a_bajar_las_claves() -> None:
    """Google rotó las claves: el kid nuevo dispara una bajada (pasado el minuto)."""
    google = _Google([_jwk(KEY_A, "kid-a")])
    clock = _Clock()
    verifier = _verifier(google, clock)
    await verifier.verify(_token())
    google.keys = [_jwk(KEY_A, "kid-a"), _jwk(KEY_B, "kid-b")]
    clock.now += 61
    assert await verifier.verify(_token(key=KEY_B, kid="kid-b"))
    assert google.calls == 2


async def test_kid_desconocido_baja_como_mucho_una_vez_por_minuto() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")])
    clock = _Clock()
    verifier = _verifier(google, clock)
    await verifier.verify(_token())
    for _ in range(3):
        with pytest.raises(InvalidGoogleTokenError):
            await verifier.verify(_token(key=KEY_B, kid="kid-x"))
    assert google.calls == 1
    clock.now += 61
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(key=KEY_B, kid="kid-x"))
    assert google.calls == 2


async def test_si_la_bajada_falla_se_usan_las_cacheadas_vencidas() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")], cache_control="max-age=60")
    clock = _Clock()
    verifier = _verifier(google, clock)
    await verifier.verify(_token())
    google.fail = True
    clock.now += 120
    assert await verifier.verify(_token())
    assert google.calls == 2


async def test_sin_ninguna_clave_es_503() -> None:
    google = _Google([_jwk(KEY_A, "kid-a")])
    google.fail = True
    verifier = _verifier(google)
    with pytest.raises(GoogleKeysUnavailableError):
        await verifier.verify(_token())


async def test_kid_nuevo_con_la_bajada_caida_es_503() -> None:
    """No se puede saber si el kid es de Google: no es un 401, es un 503."""
    google = _Google([_jwk(KEY_A, "kid-a")])
    clock = _Clock()
    verifier = _verifier(google, clock)
    await verifier.verify(_token())
    google.fail = True
    clock.now += 61
    with pytest.raises(GoogleKeysUnavailableError):
        await verifier.verify(_token(key=KEY_B, kid="kid-b"))
    # Dentro del mismo minuto no se vuelve a intentar, pero sigue siendo un 503.
    clock.now += 10
    with pytest.raises(GoogleKeysUnavailableError):
        await verifier.verify(_token(key=KEY_B, kid="kid-b"))
    assert google.calls == 2
    # Cuando Google vuelve, un kid que no está es un token inválido.
    google.fail = False
    clock.now += 61
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(key=KEY_B, kid="kid-b"))
    assert google.calls == 3


async def test_una_clave_con_campos_raros_se_descarta_sola() -> None:
    google = _Google([{**_jwk(KEY_B, "kid-b"), "n": 12345}, _jwk(KEY_A, "kid-a")])
    verifier = _verifier(google)
    assert await verifier.verify(_token())
    with pytest.raises(InvalidGoogleTokenError):
        await verifier.verify(_token(key=KEY_B, kid="kid-b"))


async def test_pedidos_simultaneos_bajan_las_claves_una_sola_vez() -> None:
    calls = 0

    async def slow(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.05)
        return httpx.Response(200, json={"keys": [_jwk(KEY_A, "kid-a")]})

    http = httpx.AsyncClient(transport=httpx.MockTransport(slow))
    verifier = GoogleIdTokenVerifier(CLIENT_ID, http, monotonic=_Clock())

    results = await asyncio.gather(*(verifier.verify(_token(jti=f"j{i}")) for i in range(10)))

    assert len(results) == 10
    assert calls == 1


async def test_jwks_sin_claves_usables_es_503() -> None:
    google = _Google([_jwk(KEY_A, "kid-a", use="enc"), {"kty": "EC", "kid": "kid-ec"}, "basura"])  # type: ignore[list-item]
    verifier = _verifier(google)
    with pytest.raises(GoogleKeysUnavailableError):
        await verifier.verify(_token())


async def test_la_red_caida_es_503() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("sin red")

    http = httpx.AsyncClient(transport=httpx.MockTransport(boom))
    verifier = GoogleIdTokenVerifier(CLIENT_ID, http, monotonic=_Clock())
    with pytest.raises(GoogleKeysUnavailableError):
        await verifier.verify(_token())


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("public, max-age=19800, must-revalidate, no-transform", 19800.0),
        ("max-age=5", 60.0),
        ("max-age=9999999", 86400.0),
        ("no-cache", 3600.0),
        (None, 3600.0),
    ],
)
def test_keys_max_age(header: str | None, expected: float) -> None:
    assert keys_max_age(header) == expected


def test_client_id_vacio_no_arma_el_verificador() -> None:
    with pytest.raises(ValueError, match="client_id"):
        GoogleIdTokenVerifier("", httpx.AsyncClient())
