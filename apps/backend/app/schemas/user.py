"""Schemas Pydantic para el dominio de usuario.

Mirror del modelo SQLAlchemy ``app/models/user.py``. La fuente de verdad
del contrato request/response es esta capa; el frontend (Zod en
``packages/shared-schemas/``) replica a mano cuando hace falta.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import ConfigDict, EmailStr, Field, field_validator, model_validator
from pydantic_core import PydanticCustomError

from app.core.timezones import validate_iana_tz
from app.schemas.base import NO_NUL, YnaraBaseModel


class UserBase(YnaraBaseModel):
    """Campos públicos del usuario; la base de ``UserOut``.

    El alta no tiene schema de dominio: el wire usa ``RegisterRequest``
    (``app/schemas/auth.py``), acotado a propósito.
    """

    email: EmailStr | None = None
    display_name: str | None = Field(default=None, max_length=40)
    is_ephemeral: bool = False
    onboarding_completed: bool = False
    # Huso horario IANA del usuario. Default ``UTC`` (espeja ``users.time_zone``
    # server_default). La validación IANA real se aplica en ``UserUpdate`` (la vía de
    # mutación desde el wire); ``UserOut`` se construye desde el ORM (valor ya válido).
    time_zone: str = Field(default="UTC")
    # Prefs OPERATIVAS del onboarding (modos de interés + a11y) — espeja
    # ``users.preferences`` (JSONB). Viaja como ``dict`` RAW, NO tipado contra
    # ``UserPreferences`` (ADR-026): las filas pre-onboarding tienen ``{}`` y no validarían
    # contra el shape tipado; el FE le da forma con Zod. Default ``{}`` (espeja el
    # server_default de la columna).
    preferences: dict = Field(default_factory=dict)
    retention_sensitive_days: int = Field(default=180, ge=30, le=365)


# Rango de la velocidad de la voz que se guarda (el deslizador de «Vos → Voz»). El tope
# que llega a cada proveedor lo aplica además su cliente (ElevenLabs acepta menos).
VOICE_SPEED_MIN = 0.8
VOICE_SPEED_MAX = 1.3

# Con cuántos minutos de anticipación se puede avisar un evento.
NotifyLeadMinutes = Literal[5, 10, 15, 30, 60]
# «Tu día» sale a la mañana, de 05:00 a 11:55 y cada 5 minutos (la frecuencia del beat).
DAILY_TIME_PATTERN = r"^(0[5-9]|1[01]):[0-5][05]$"

# Los ajustes llegan como JSON del wire (``theme`` str->Literal, ``voice_speed`` int->float):
# ``strict=False`` a nivel modelo, como el resto de los requests, con ``extra='forbid'``:
# una clave desconocida es 422 (no se guarda basura en el JSONB).
_PREFS_REQUEST_CONFIG = ConfigDict(
    strict=False,
    from_attributes=True,
    populate_by_name=True,
    extra="forbid",
)


class A11yPatch(YnaraBaseModel):
    """Parte de ``a11y`` que cambia (todo opcional; lo demás queda como estaba).

    Mismos valores que ``A11yPrefs`` del onboarding (que sigue exigiendo los tres).
    """

    model_config = _PREFS_REQUEST_CONFIG

    text_size: Literal["sm", "md", "lg"] | None = None
    high_contrast: bool | None = None
    motion: Literal["auto", "reduce", "normal"] | None = None


class PreferencesPatch(YnaraBaseModel):
    """Ajustes de «Vos» que viajan con la cuenta (``users.preferences``, JSONB).

    Va dentro de ``PATCH /v1/users/me`` como ``preferences`` y el servidor lo MERGEA
    sobre lo guardado (``merge_preferences``): solo cambia lo que viene, ``a11y`` campo
    por campo, y nunca pisa ``interested_modes`` ni otra clave del onboarding. ``null``
    en un campo es lo mismo que no mandarlo. ``memory_paused`` pausa la memoria: no se
    consolida el turno y las tools ``memory.*`` responden «en pausa».

    ``notify_reminders``, ``notify_events`` y ``notify_daily`` prenden o apagan cada tipo
    de aviso por Web Push (ADR-042). Valen ``true`` mientras la persona no los apague: el
    default vive en el lector (``app.services.preferences.notify_enabled``), no acá, porque
    un ``true`` por default se guardaría en cada PATCH y pisaría un ``false`` guardado.

    ``notify_events_lead_min`` es la anticipación del aviso de un evento y
    ``notify_daily_time`` la hora local de «Tu día» (``"HH:MM"``); sin guardar valen 10
    minutos y 08:30 (también en el lector).
    """

    model_config = _PREFS_REQUEST_CONFIG

    theme: Literal["light", "dark", "system"] | None = None
    a11y: A11yPatch | None = None
    hands_free: bool | None = None
    speak_replies: bool | None = None
    voice_speed: float | None = Field(default=None, ge=VOICE_SPEED_MIN, le=VOICE_SPEED_MAX)
    memory_paused: bool | None = None
    notify_reminders: bool | None = None
    notify_events: bool | None = None
    notify_daily: bool | None = None
    notify_events_lead_min: NotifyLeadMinutes | None = None
    notify_daily_time: str | None = Field(default=None, pattern=DAILY_TIME_PATTERN)


class UserUpdate(YnaraBaseModel):
    """Update parcial; cualquier campo opcional puede mandarse.

    ``preferences`` NO se asigna tal cual: el endpoint lo mergea sobre la columna.
    """

    display_name: Annotated[str, Field(max_length=40), NO_NUL] | None = None
    onboarding_completed: bool | None = None
    time_zone: str | None = None
    retention_sensitive_days: int | None = Field(default=None, ge=30, le=365)
    preferences: PreferencesPatch | None = None

    @field_validator("time_zone")
    @classmethod
    def _check_time_zone_iana(cls, v: str | None) -> str | None:
        """Valida que ``time_zone`` (si viene) sea un identificador IANA real.

        Reusa ``validate_iana_tz`` (sede única, DRY con ``calendar.py``). Un valor
        inválido -> ``PydanticCustomError`` (que Pydantic convierte en 422) con ``type``
        estable y SIN ecoar el string inválido (regla #4). ``None`` (campo no enviado)
        pasa intacto: el PATCH es parcial.
        """
        if v is None:
            return v
        try:
            return validate_iana_tz(v)
        except ValueError:
            # ``from None`` (regla #4): el ctx del custom error solo lleva loc/type,
            # nunca el valor original.
            raise PydanticCustomError(
                "invalid_time_zone",
                "time_zone debe ser un identificador IANA válido.",
            ) from None


class UserOut(UserBase):
    """Respuesta — incluye ID y timestamps; nunca el hash de password.

    ``has_password`` y ``has_google`` (ADR-032 D3) dicen cómo entra la cuenta; salen de las
    propiedades homónimas del modelo, no del hash ni del ``sub`` de Google. Una cuenta
    efímera no tiene ninguna de las dos.
    """

    id: UUID
    created_at: datetime
    updated_at: datetime
    has_password: bool = False
    has_google: bool = False


class AccountDeleteRequest(YnaraBaseModel):
    """Payload de ``DELETE /v1/users/me``: cómo se confirma el borrado (ADR-032 D6).

    Exactamente uno de:

    - ``password``: la contraseña actual. Mismo trato que ``LoginRequest.password``
      (``app/schemas/auth.py``): ``str`` SIN ``min_length`` / ``max_length``. Un 422 por
      largo sería un oráculo de la política de contraseñas; si coincide o no lo decide
      bcrypt en el endpoint (403 si no coincide).
    - ``google_credential``: un ID token nuevo de Google, pedido con el ``nonce`` de
      ``POST /v1/users/me/delete-challenge``. Mismo tope que ``GoogleSignInRequest``.

    Los dos o ninguno: 422. Un campo mandado en ``null`` cuenta como mandado y también da
    422, así ``{"password": null, "google_credential": "..."}`` no pasa como si fuera solo
    Google (Zod rechaza el ``null`` igual). ``strict=False`` por el mismo motivo que los
    requests de auth; ``extra='forbid'`` se mantiene: un campo de más da 422. El 422 nunca
    devuelve el valor mandado (``app/core/validation_errors.py``, regla #4).
    """

    model_config = ConfigDict(
        strict=False,
        from_attributes=True,
        populate_by_name=True,
        extra="forbid",
        hide_input_in_errors=True,
    )

    password: str | None = None
    google_credential: str | None = Field(default=None, min_length=1, max_length=8192)

    @model_validator(mode="after")
    def _exactly_one(self) -> AccountDeleteRequest:
        sent = self.model_fields_set & {"password", "google_credential"}
        if len(sent) != 1 or any(getattr(self, field) is None for field in sent):
            raise PydanticCustomError(
                "delete_confirmation",
                "hace falta exactamente uno de password o google_credential",
            )
        return self


class DeleteChallengeOut(YnaraBaseModel):
    """Respuesta de ``POST /v1/users/me/delete-challenge`` (ADR-032 D6).

    ``nonce`` es el que la web le pasa a Google para pedir el ID token que confirma el
    borrado. Vale 5 minutos y sirve una sola vez.
    """

    nonce: str
