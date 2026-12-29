"""Confirmar una acción sensible con un ID token nuevo de Google (ADR-032 D6).

Es la prueba de identidad de una cuenta sin contraseña: la usan el borrado de la cuenta
(``users.py``) y crear una contraseña (``auth.py``). Cada una tiene su propio desafío, así
un token pedido para una no confirma la otra.

Regla #4: ni el token ni sus claims van a logs ni a respuestas de error.
"""

from __future__ import annotations

import hmac
from collections.abc import Awaitable, Callable

from fastapi import HTTPException, status

from app.api.v1._http import service_unavailable
from app.core.google_id_token import (
    GoogleIdTokenVerifier,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
    single_use_ttl,
)
from app.core.token_store import TokenStore, TokenStoreUnavailableError
from app.models.user import User

# Detail del 403 cuando la confirmación no sirve (token inválido, de otra cuenta, sin el
# desafío vigente) o la cuenta no confirma con Google. No es un 401: el front lo trata como
# sesión vencida y cerraría la sesión.
_FORBIDDEN_DETAIL = "confirmacion con google invalida"


def google_forbidden() -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=_FORBIDDEN_DETAIL)


def confirms_with_google(user: User) -> bool:
    """Una cuenta sin contraseña y unida a Google se confirma con Google."""
    return user.password_hash is None and user.google_sub is not None


async def confirm_with_google(
    user: User,
    credential: str,
    verifier: GoogleIdTokenVerifier | None,
    store: TokenStore,
    *,
    consume_challenge: Callable[[str, str], Awaitable[bool]],
) -> None:
    """Confirma con un ID token nuevo de Google, o levanta.

    403 si la cuenta no confirma con Google, si el token no es válido, si es de otra
    cuenta de Google o si no trae el desafío vigente de este usuario (el que consume
    ``consume_challenge``). 503 sin el verificador, sin las claves de Google o sin Redis:
    no se puede confirmar, y no es culpa de quien pide. El desafío se consume una sola vez
    y el ``jti`` queda marcado, así el token tampoco sirve después para
    ``POST /v1/auth/google``.
    """
    if not confirms_with_google(user):
        raise google_forbidden()
    if verifier is None:
        raise service_unavailable()
    try:
        identity = await verifier.verify(credential)
    except InvalidGoogleTokenError as exc:
        raise google_forbidden() from exc
    except GoogleKeysUnavailableError as exc:
        raise service_unavailable() from exc
    # En bytes: con ``str``, ``compare_digest`` levanta ante cualquier carácter no ASCII.
    google_sub = (user.google_sub or "").encode()
    if identity.nonce is None or not hmac.compare_digest(identity.sub.encode(), google_sub):
        raise google_forbidden()
    try:
        consumed = await consume_challenge(str(user.id), identity.nonce)
        if not consumed:
            raise google_forbidden()
        first_use = await store.claim_google_token(
            identity.jti, ttl_seconds=single_use_ttl(identity)
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    if not first_use:
        raise google_forbidden()
