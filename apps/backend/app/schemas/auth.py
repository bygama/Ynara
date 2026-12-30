"""Schemas HTTP del modulo ``/v1/auth`` (register + login).

Contrato wire de auth: separado de los schemas de dominio de usuario
(``app/schemas/user.py``). Hereda ``YnaraBaseModel`` (strict=True,
extra=forbid). La respuesta de ``register`` es ``UserOut`` (reusa el schema de
usuario, que NUNCA expone ``password_hash``); ``token`` devuelve ``TokenOut``.

El request de register es un schema acotado a (email, password, display_name) a
proposito: no hereda de ``UserBase``, que trae ``is_ephemeral`` /
``retention_sensitive_days`` / ``onboarding_completed`` y abriria un
mass-assignment desde el wire.

Nota de strict mode + el body de FastAPI (mismo caso que ``ChatHttpRequest``):
    ``YnaraBaseModel`` hereda ``strict=True``. FastAPI parsea el body JSON a un
    ``dict`` y valida con ``model_validate(dict)``. Los campos de los requests
    de auth son ``str`` / ``EmailStr`` (sin coercion enum/UUID), asi que strict
    los acepta tal cual del wire. Aun asi se override-a ``strict=False`` en
    ``RegisterRequest`` / ``LoginRequest`` por consistencia con el resto de los
    requests wire y para no depender de ese detalle; las constraints
    (``min_length`` / ``max_length``) y ``extra='forbid'`` se mantienen.
    ``TokenOut`` (response) sigue strict.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import ConfigDict, EmailStr, Field, ValidationInfo, field_validator

from app.core.constants import INVITE_CODE_MAX_LENGTH
from app.schemas.base import NO_NUL, YnaraBaseModel

PASSWORD_MIN_LENGTH = 10
PASSWORD_MAX_LENGTH = 128

# Lista acotada de contraseñas comunes que cumplen longitud + letra + dígito.
_COMMON_PASSWORDS: frozenset[str] = frozenset(
    {
        "123456789a",
        "1234567890a",
        "abc1234567",
        "admin12345",
        "changeme12",
        "contrasena1",
        "contraseña1",
        "iloveyou12",
        "letmein123",
        "password12",
        "password123",
        "password1234",
        "qwerty1234",
        "qwerty12345",
        "welcome123",
        "ynara12345",
    }
)


class RegisterRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/register``.

    Acotado a propósito (no hereda de ``UserBase``): el wire no puede setear
    ``is_ephemeral`` / ``retention_sensitive_days`` / ``onboarding_completed``.
    """

    # Override del strict heredado SOLO para el request wire (consistencia con
    # ChatHttpRequest). Los campos son str/EmailStr, pero relajar strict evita
    # depender de ese detalle. Constraints + extra=forbid siguen.
    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    email: EmailStr
    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)
    display_name: Annotated[str, Field(max_length=40), NO_NUL] | None = None
    # Opcional en el wire: lo exige el handler solo si ``AUTH_INVITE_REQUIRED`` está
    # prendido; apagado (el default), se ignora. Un 422 por largo no ecoa el código
    # porque ningún 422 devuelve el ``input`` (``app/core/validation_errors.py``);
    # ``hide_input_in_errors`` solo cubre el ``str()`` del ``ValidationError``.
    invite_code: Annotated[str, Field(max_length=INVITE_CODE_MAX_LENGTH), NO_NUL] | None = None

    @field_validator("password")
    @classmethod
    def _validate_password_strength(cls, value: str, info: ValidationInfo) -> str:
        """Exige letra + dígito, rechaza contraseñas comunes y el propio email (sin ecoar)."""
        return _check_password_strength(value, info.data.get("email"))


def _check_password_strength(value: str, email: object) -> str:
    """Reglas de una contraseña nueva (register y reset): letra + dígito, no común, sin el mail."""
    if not any(ch.isalpha() for ch in value) or not any(ch.isdigit() for ch in value):
        raise ValueError("la contraseña debe incluir al menos una letra y un número")
    if value.strip().lower() in _COMMON_PASSWORDS:
        raise ValueError("la contraseña elegida es demasiado común")
    if email and password_includes_email(value, str(email)):
        raise ValueError(PASSWORD_INCLUDES_EMAIL_MESSAGE)
    return value


PASSWORD_INCLUDES_EMAIL_MESSAGE = "la contraseña no puede incluir tu dirección de correo"  # noqa: S105


def password_includes_email(password: str, email: str) -> bool:
    """Si la contraseña lleva el mail, o la parte de antes de la arroba (desde 4 letras)."""
    lowered = password.lower()
    email_lower = email.lower()
    local_part = email_lower.split("@", 1)[0]
    return email_lower in lowered or (len(local_part) >= 4 and local_part in lowered)


class PasswordForgotRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/password/forgot`` (ADR-034 D2)."""

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    email: EmailStr


class PasswordResetRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/password/reset`` (ADR-034 D4).

    ``code`` acepta los 8 caracteres con espacios o guiones de por medio (se normalizan
    en el service); el tope de largo solo frena un body inflado. ``new_password`` sigue
    las reglas del register.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    email: EmailStr
    code: str = Field(min_length=1, max_length=32)
    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)

    @field_validator("new_password")
    @classmethod
    def _validate_password_strength(cls, value: str, info: ValidationInfo) -> str:
        """Mismas reglas que el register (sin ecoar la contraseña)."""
        return _check_password_strength(value, info.data.get("email"))


class _NewPasswordRequest(YnaraBaseModel):
    """Una contraseña nueva para la cuenta con sesión iniciada: reglas del register.

    Que no incluya el mail lo mira el endpoint: el mail no viaja en el body.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)

    @field_validator("new_password")
    @classmethod
    def _validate_password_strength(cls, value: str) -> str:
        return _check_password_strength(value, None)


class PasswordChangeRequest(_NewPasswordRequest):
    """Payload de ``POST /v1/auth/password/change``.

    ``current_password`` va sin ``min_length`` / ``max_length``, como en ``LoginRequest``:
    si coincide o no lo decide bcrypt en el endpoint.
    """

    current_password: str


class PasswordSetRequest(_NewPasswordRequest):
    """Payload de ``POST /v1/auth/password/set``: crea la contraseña de una cuenta de Google.

    ``google_credential`` es un ID token nuevo, pedido con el ``nonce`` de
    ``POST /v1/auth/password/set/challenge``. Mismo tope que ``GoogleSignInRequest``.
    """

    google_credential: str = Field(min_length=1, max_length=8192)


class RevokeOtherSessionsRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/sessions/revoke-others``: el refresh vigente de esta sesión.

    Un access robado solo no alcanza para quedarse con la cuenta y echar a la dueña.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    refresh_token: str = Field(min_length=1, max_length=8192)


class PasswordChallengeOut(YnaraBaseModel):
    """Respuesta de ``POST /v1/auth/password/set/challenge``.

    ``nonce`` es el que la web le pasa a Google para pedir el ID token. Vale 5 minutos y
    sirve una sola vez, solo para crear la contraseña.
    """

    nonce: str


class LoginRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/token``.

    ``password`` SIN ``min_length`` / ``max_length`` a propósito: un 422 por
    longitud seria un oráculo de formato (revelaria la politica de password al
    atacante). Login solo distingue 200 / 401; la validez del password se decide
    en el service, no en el schema.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )

    email: EmailStr
    password: str


class TokenOut(YnaraBaseModel):
    """Response de ``POST /v1/auth/token`` y ``/auth/refresh``: el access JWT (Bearer).

    ``refresh_token`` (issue #63) es additive y no-breaking: un campo opcional con
    default ``None`` en un RESPONSE no rompe a ningún cliente (el que solo lee
    ``access_token``/``token_type`` lo ignora; ``extra='forbid'`` aplica al INPUT,
    no a la serialización). Lo emiten ``/auth/token`` y ``/auth/refresh``.
    """

    access_token: str
    # S105: "bearer" no es una credencial; es el tipo de token del RFC 6750.
    token_type: Literal["bearer"] = "bearer"  # noqa: S105
    refresh_token: str | None = None


class RefreshRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/refresh``: el refresh token a rotar.

    Mismo override de strict que los demás requests wire (consistencia). El token
    es un ``str`` opaco; ``verify_token(expected_type="refresh")`` lo valida en el
    handler.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )

    refresh_token: str


class LogoutRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/logout``: el refresh token a revocar (opcional).

    El access se revoca siempre (sale del header ``Authorization``). El
    ``refresh_token`` es opcional: si viene y es válido, también se blocklistea;
    si es inválido, se ignora en silencio (logout idempotente y best-effort).
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
    )

    refresh_token: str | None = None


class GoogleSignInRequest(YnaraBaseModel):
    """Payload de ``POST /v1/auth/google`` (ADR-032 D1): el ID token que dio Google.

    ``credential`` es el nombre que usa Google Identity Services. El tope de largo es
    holgado (un ID token mide ~1 KB) y corta un body desmedido antes de decodificarlo.
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    credential: str = Field(min_length=1, max_length=8192)


class GoogleTokenOut(TokenOut):
    """Response de ``POST /v1/auth/google``: los tokens del login más ``account_linked``.

    ``account_linked`` es ``True`` cuando este ingreso unió con Google una cuenta que
    entraba con contraseña: la contraseña dejó de valer y la web lo explica.
    """

    account_linked: bool = False
