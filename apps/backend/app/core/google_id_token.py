"""Verificación del ID token de Google (ADR-032 D1).

El front usa Google Identity Services: Google le da un ID token (un JWT firmado con RS256)
y el front lo manda a ``POST /v1/auth/google``. Este módulo lo verifica contra las claves
públicas de Google. Es independiente de los JWT de Ynara (``app/core/security.py``, HS256
con el secret): acá RS256 se usa solo para verificar lo que firma Google.

Qué se exige del token:

- ``algorithms=["RS256"]`` fijo en el código, nunca leído del header; el header trae un
  ``kid`` que tiene que estar entre las claves de Google.
- Claims obligatorios: ``exp``, ``iat``, ``iss``, ``aud``, ``sub``, ``jti`` y ``email``.
  ``aud`` es exactamente el Client ID (no una lista que lo contenga), ``iss`` es
  ``accounts.google.com`` o ``https://accounts.google.com``, con 60 s de margen de reloj.
- ``email_verified`` es el booleano ``True`` (no el string ``"true"``).
- ``jti`` es lo que usa el endpoint para aceptar cada token una sola vez.

Claves de Google (``https://www.googleapis.com/oauth2/v3/certs``):

- Se bajan con el ``httpx.AsyncClient`` del verificador (5 s de timeout) y se cachean
  según el ``max-age`` del ``Cache-Control``. Un lock evita que dos pedidos las bajen a la
  vez.
- Ante un ``kid`` desconocido o claves vencidas se vuelven a bajar, como mucho una vez
  por minuto (también si la bajada anterior falló: con Google caído no se encola un
  timeout por pedido).
- Si la bajada falla, se siguen usando las cacheadas aunque hayan vencido.

Errores: ``InvalidGoogleTokenError`` (el endpoint responde un 401 uniforme) y
``GoogleKeysUnavailableError`` (503): no hay ninguna clave con la que verificar, porque
nunca se pudieron bajar o porque el ``kid`` es nuevo y la última bajada falló (también
si en ese minuto no toca volver a intentar).

Quien marca el token como usado (``TokenStore.claim_google_token``) tiene que guardar la
marca hasta ``exp + CLOCK_SKEW_SECONDS``: el verificador acepta tokens hasta ese momento.

Regla #4: ni el token ni sus claims (mail incluido) van a logs ni a mensajes de error; el
detalle de PyJWT queda solo en ``__cause__``.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx
import jwt

logger = logging.getLogger(__name__)

GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")
# Algoritmo fijo: nunca se lee del header (cierra la confusión de algoritmos).
_ALGORITHMS = ["RS256"]
CLOCK_SKEW_SECONDS = 60
KEYS_FETCH_TIMEOUT_S = 5.0
# Mínimo entre dos bajadas de claves que no vienen de un vencimiento normal.
KEYS_REFETCH_MIN_INTERVAL_S = 60.0
# Vida de las claves si Google no manda ``max-age``, y los topes del que manda.
_DEFAULT_KEYS_MAX_AGE_S = 3600.0
_MIN_KEYS_MAX_AGE_S = 60.0
_MAX_KEYS_MAX_AGE_S = 86400.0
_MAX_AGE_RE = re.compile(r"(?:^|[,\s])max-age=(\d+)", re.IGNORECASE)
_REQUIRED_CLAIMS = ["exp", "iat", "iss", "aud", "sub", "jti", "email"]
# Topes de largo: ``sub`` entra en ``users.google_sub`` (255) y ``email`` en
# ``users.email`` (254).
_MAX_SUB = 255
_MAX_EMAIL = 254
_MAX_SHORT_CLAIM = 256
_MAX_CREDENTIAL = 8192


class InvalidGoogleTokenError(Exception):
    """El ID token no es válido (firma, claims, emisor, audiencia o vencimiento)."""


class GoogleKeysUnavailableError(Exception):
    """No hay ninguna clave de Google con la que verificar el token (503)."""


@dataclass(frozen=True, slots=True)
class GoogleIdentity:
    """Lo que el backend usa de un ID token verificado.

    ``email`` viene tal cual de Google (sin normalizar). ``hd`` es el dominio de Google
    Workspace, si la cuenta es de uno. ``nonce`` es el que pidió quien abrió Google (lo
    usa la confirmación del borrado de cuenta, ADR-032 D6).
    """

    sub: str
    email: str
    hd: str | None
    jti: str
    exp: int
    nonce: str | None


def single_use_ttl(identity: GoogleIdentity, *, now: float | None = None) -> int:
    """Segundos que tiene que durar la marca de uso único del token (al menos 1).

    El verificador acepta el token hasta ``exp + CLOCK_SKEW_SECONDS``: la marca tiene que
    durar hasta ahí, o el token se podría reusar en ese margen. Lo usan el ingreso y el
    borrado de cuenta, para que el cálculo viva en un solo lugar.
    """
    current = int(time.time() if now is None else now)
    return max(identity.exp + CLOCK_SKEW_SECONDS - current, 1)


def keys_max_age(cache_control: str | None) -> float:
    """Segundos de vida de las claves según el ``Cache-Control`` de Google, acotados."""
    if cache_control:
        match = _MAX_AGE_RE.search(cache_control)
        if match is not None:
            return min(max(float(match.group(1)), _MIN_KEYS_MAX_AGE_S), _MAX_KEYS_MAX_AGE_S)
    return _DEFAULT_KEYS_MAX_AGE_S


def _parse_keys(body: object) -> dict[str, jwt.PyJWK]:
    """Las claves RSA de firma del JWKS de Google, por ``kid``. Ignora las que no sirven."""
    if not isinstance(body, dict):
        return {}
    raw_keys = body.get("keys")
    if not isinstance(raw_keys, list):
        return {}
    keys: dict[str, jwt.PyJWK] = {}
    for raw in raw_keys:
        if not isinstance(raw, dict):
            continue
        kid = raw.get("kid")
        if not isinstance(kid, str) or not kid:
            continue
        if raw.get("kty") != "RSA" or raw.get("alg", "RS256") != "RS256":
            continue
        if raw.get("use", "sig") != "sig":
            continue
        try:
            keys[kid] = jwt.PyJWK(raw, algorithm="RS256")
        except (jwt.PyJWTError, TypeError, ValueError, KeyError):
            # Una clave con campos de tipo raro se descarta sola, sin tirar el resto.
            continue
    return keys


def _optional_str(payload: dict[str, Any], name: str) -> str | None:
    value = payload.get(name)
    if value is None:
        return None
    if not isinstance(value, str) or not value or len(value) > _MAX_SHORT_CLAIM:
        raise InvalidGoogleTokenError
    return value


def _required_str(payload: dict[str, Any], name: str, *, max_length: int) -> str:
    value = payload.get(name)
    if not isinstance(value, str) or not value or len(value) > max_length:
        raise InvalidGoogleTokenError
    return value


class GoogleIdTokenVerifier:
    """Verifica ID tokens de Google para un Client ID, con las claves cacheadas.

    Vive en ``app.state`` (lo arma el lifespan si hay ``GOOGLE_CLIENT_ID``) y es dueño de
    su ``httpx.AsyncClient``: ``aclose`` lo cierra.
    """

    def __init__(
        self,
        client_id: str,
        http: httpx.AsyncClient,
        *,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if not client_id:
            msg = "client_id vacío"
            raise ValueError(msg)
        self._client_id = client_id
        self._http = http
        self._monotonic = monotonic
        self._keys: dict[str, jwt.PyJWK] = {}
        self._expires_at = 0.0
        self._last_fetch: float | None = None
        # Si la última bajada falló: un kid nuevo es 503 hasta que una bajada salga bien.
        self._last_fetch_ok = False
        self._lock = asyncio.Lock()

    async def aclose(self) -> None:
        await self._http.aclose()

    async def verify(self, credential: str) -> GoogleIdentity:
        """Verifica el ID token y devuelve la identidad.

        Raises:
            InvalidGoogleTokenError: el token no es válido.
            GoogleKeysUnavailableError: no hay clave con la que verificarlo.
        """
        # Un JWT es siempre ASCII; sin este corte, un surrogate suelto rompe la decodificación
        # del header con un UnicodeEncodeError (un 500) en vez de un 401.
        if not credential or len(credential) > _MAX_CREDENTIAL or not credential.isascii():
            raise InvalidGoogleTokenError
        try:
            header = jwt.get_unverified_header(credential)
        except jwt.PyJWTError as exc:
            raise InvalidGoogleTokenError from exc
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid or len(kid) > _MAX_SHORT_CLAIM:
            raise InvalidGoogleTokenError
        key = await self._key_for(kid)
        try:
            payload = jwt.decode(
                credential,
                key,
                algorithms=_ALGORITHMS,
                audience=self._client_id,
                issuer=GOOGLE_ISSUERS,
                leeway=CLOCK_SKEW_SECONDS,
                options={"require": _REQUIRED_CLAIMS},
            )
        except jwt.PyJWTError as exc:
            raise InvalidGoogleTokenError from exc
        return self._identity(payload)

    def _identity(self, payload: dict[str, Any]) -> GoogleIdentity:
        # PyJWT acepta un ``aud`` que sea una lista que contenga el Client ID; Google manda
        # un string, y se exige exacto.
        if payload.get("aud") != self._client_id:
            raise InvalidGoogleTokenError
        if payload.get("email_verified") is not True:
            raise InvalidGoogleTokenError
        exp = payload.get("exp")
        if not isinstance(exp, int) or isinstance(exp, bool):
            raise InvalidGoogleTokenError
        return GoogleIdentity(
            sub=_required_str(payload, "sub", max_length=_MAX_SUB),
            email=_required_str(payload, "email", max_length=_MAX_EMAIL),
            hd=_optional_str(payload, "hd"),
            jti=_required_str(payload, "jti", max_length=_MAX_SHORT_CLAIM),
            exp=exp,
            nonce=_optional_str(payload, "nonce"),
        )

    async def _key_for(self, kid: str) -> jwt.PyJWK:
        key = self._keys.get(kid)
        if key is not None and self._monotonic() < self._expires_at:
            return key
        async with self._lock:
            # Otro pedido pudo haberlas bajado mientras se esperaba el lock.
            key = self._keys.get(kid)
            now = self._monotonic()
            if key is not None and now < self._expires_at:
                return key
            if self._last_fetch is None or now - self._last_fetch >= KEYS_REFETCH_MIN_INTERVAL_S:
                await self._refresh()
            key = self._keys.get(kid)
            if key is not None:
                # Recién bajada, o vencida pero la bajada falló o no tocaba: sirve igual.
                return key
            # Sin claves, o con la última bajada fallida (en este pedido o en uno anterior
            # del mismo minuto): no se sabe si el kid es de Google, así que 503 y no 401.
            if not self._keys or not self._last_fetch_ok:
                raise GoogleKeysUnavailableError
            raise InvalidGoogleTokenError

    async def _refresh(self) -> None:
        """Baja las claves y anota si salió bien; si falla, quedan las anteriores."""
        self._last_fetch = self._monotonic()
        self._last_fetch_ok = False
        try:
            response = await self._http.get(GOOGLE_CERTS_URL, timeout=KEYS_FETCH_TIMEOUT_S)
            response.raise_for_status()
            keys = _parse_keys(response.json())
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("google_id_token: no se bajaron las claves: %s", type(exc).__name__)
            return
        if not keys:
            logger.warning("google_id_token: la respuesta de claves no trajo ninguna usable")
            return
        self._keys = keys
        self._expires_at = self._monotonic() + keys_max_age(response.headers.get("cache-control"))
        self._last_fetch_ok = True
