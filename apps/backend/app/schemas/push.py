"""Schemas Pydantic de los avisos por Web Push (``/v1/push``, ADR-042).

``PushSubscriptionIn`` es el body de ``POST /v1/push/subscriptions``: lo que devuelve
``PushSubscription.toJSON()`` en el navegador (``endpoint``, ``expirationTime`` y ``keys``).
El endpoint tiene que ser https a un servicio de push conocido (sin eso el servidor podría
terminar mandando pedidos a su propia red) y las claves, base64url válidas. Los errores
nunca repiten el valor recibido (regla 4a): el endpoint es una credencial de envío.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import ConfigDict, Field, field_validator, model_validator
from pydantic_core import PydanticCustomError

from app.integrations.web_push_crypto import (
    InvalidKeyError,
    is_push_endpoint,
    validate_subscription_keys,
)
from app.schemas.base import NO_NUL, YnaraBaseModel

_WIRE_REQUEST_CONFIG = ConfigDict(
    strict=False,
    from_attributes=True,
    populate_by_name=True,
    extra="forbid",
    hide_input_in_errors=True,
)

# Mismo tope que ``device_tokens.token``: un endpoint de WNS (Edge en Windows) puede pasar
# los 512 caracteres.
_Endpoint = Annotated[str, Field(min_length=1, max_length=2048), NO_NUL]


def _check_endpoint(value: str) -> str:
    if not is_push_endpoint(value):
        raise PydanticCustomError(
            "push_endpoint",
            "endpoint tiene que ser https a un servicio de push de un navegador.",
        )
    return value


class PushKeys(YnaraBaseModel):
    """Las claves de la suscripción, en base64url."""

    model_config = _WIRE_REQUEST_CONFIG

    p256dh: Annotated[str, Field(min_length=1, max_length=128), NO_NUL]
    auth: Annotated[str, Field(min_length=1, max_length=64), NO_NUL]


class PushSubscriptionIn(YnaraBaseModel):
    """Body de ``POST /v1/push/subscriptions`` (``PushSubscription.toJSON()``)."""

    model_config = _WIRE_REQUEST_CONFIG

    endpoint: _Endpoint
    # Lo manda el navegador (casi siempre ``null``); no se guarda.
    expiration_time: float | None = Field(default=None, alias="expirationTime")
    keys: PushKeys

    @field_validator("endpoint")
    @classmethod
    def _endpoint_is_a_push_service(cls, value: str) -> str:
        return _check_endpoint(value)

    @model_validator(mode="after")
    def _keys_are_valid(self) -> PushSubscriptionIn:
        try:
            validate_subscription_keys(self.keys.p256dh, self.keys.auth)
        except InvalidKeyError:
            raise PydanticCustomError(
                "push_keys", "keys no son claves de una suscripción de Web Push."
            ) from None
        return self


class PushUnsubscribeIn(YnaraBaseModel):
    """Body de ``DELETE /v1/push/subscriptions``.

    No valida el host: borrar una suscripción vieja con un endpoint que ya no aceptaríamos
    tiene que poder hacerse igual.
    """

    model_config = _WIRE_REQUEST_CONFIG

    endpoint: _Endpoint


class PushActionIn(YnaraBaseModel):
    """Body de ``POST /v1/push/actions``: el token de acción del aviso y el botón tocado.

    El token es una credencial de un solo uso: el 422 no lo repite (``hide_input_in_errors``).
    """

    model_config = _WIRE_REQUEST_CONFIG

    token: Annotated[str, Field(min_length=1, max_length=2048)]
    action: Literal["done", "snooze"]


class PushConfigOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/push/config``: la pública VAPID o ``null`` si no hay claves."""

    public_key: str | None


class PushTestOut(YnaraBaseModel):
    """Respuesta de ``POST /v1/push/test``: a cuántas suscripciones llegó el aviso."""

    sent: int
