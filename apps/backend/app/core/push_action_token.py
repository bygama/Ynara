"""Token de los botones de un aviso de recordatorio («Hecho», «En 10 minutos», ADR-042).

El aviso de un recordatorio lleva, dentro del payload cifrado, un JWT que autoriza UNA
acción sobre ESE recordatorio sin sesión: el service worker lo manda a
``POST /v1/push/actions`` cuando la persona toca un botón, y a esa altura puede no haber
una sesión abierta en el navegador.

- HS256 con una clave derivada de ``JWT_SECRET`` (HMAC con una etiqueta propia) y
  ``aud="push-action"``. Ni un access token sirve como token de acción ni al revés: la
  clave y el ``aud`` son distintos.
- Claims: ``aud``, ``sub`` (el user_id), ``rid`` (el reminder_id), ``jti`` y ``exp`` a
  24 horas. Todos obligatorios.
- De un solo uso: el endpoint reclama el ``jti`` en Redis (``claim_flag``) antes de actuar.
- Es una credencial: nunca se loguea ni viaja fuera del payload cifrado (regla 4a).
"""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import jwt

from app.core.config import Settings

__all__ = [
    "PUSH_ACTION_AUDIENCE",
    "PUSH_ACTION_LIFETIME",
    "InvalidPushActionTokenError",
    "PushActionClaims",
    "create_push_action_token",
    "verify_push_action_token",
]

PUSH_ACTION_AUDIENCE = "push-action"
PUSH_ACTION_LIFETIME = timedelta(hours=24)
_ALGORITHM = "HS256"
_KEY_LABEL = b"ynara:push-action:v1"
_REQUIRED_CLAIMS = ["aud", "sub", "rid", "jti", "exp"]


class InvalidPushActionTokenError(Exception):
    """El token no sirve: firma, ``aud``, vencido, mal formado o le falta un claim.

    No distingue el motivo hacia afuera (el endpoint responde un 401 genérico).
    """


@dataclass(frozen=True)
class PushActionClaims:
    """Lo que autoriza un token de acción válido."""

    user_id: UUID
    reminder_id: UUID
    jti: str
    expires_at: datetime


def _key(settings: Settings) -> bytes:
    """Clave propia de los tokens de acción, derivada de ``JWT_SECRET``."""
    return hmac.new(settings.jwt_secret.encode("utf-8"), _KEY_LABEL, hashlib.sha256).digest()


def create_push_action_token(
    *,
    user_id: UUID,
    reminder_id: UUID,
    settings: Settings,
    now: datetime | None = None,
) -> str:
    """El token de los botones del aviso de ``reminder_id``, válido 24 horas."""
    issued = now or datetime.now(UTC)
    claims = {
        "aud": PUSH_ACTION_AUDIENCE,
        "sub": str(user_id),
        "rid": str(reminder_id),
        "jti": uuid4().hex,
        "iat": int(issued.timestamp()),
        "exp": int((issued + PUSH_ACTION_LIFETIME).timestamp()),
    }
    return jwt.encode(claims, _key(settings), algorithm=_ALGORITHM)


def verify_push_action_token(token: str, *, settings: Settings) -> PushActionClaims:
    """Valida firma, ``aud`` y ``exp`` y devuelve los claims. Levanta
    ``InvalidPushActionTokenError`` ante cualquier falla (el detalle queda en ``__cause__``).
    """
    try:
        payload = jwt.decode(
            token,
            _key(settings),
            algorithms=[_ALGORITHM],
            audience=PUSH_ACTION_AUDIENCE,
            options={"require": _REQUIRED_CLAIMS, "verify_exp": True},
        )
        return PushActionClaims(
            user_id=UUID(str(payload["sub"])),
            reminder_id=UUID(str(payload["rid"])),
            jti=str(payload["jti"]),
            expires_at=datetime.fromtimestamp(int(payload["exp"]), tz=UTC),
        )
    except (jwt.PyJWTError, ValueError, TypeError) as exc:
        raise InvalidPushActionTokenError("token de acción inválido") from exc
