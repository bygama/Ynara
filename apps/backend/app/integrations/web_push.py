"""Cliente HTTP de Web Push (RFC 8030) con VAPID (ADR-042).

Un pedido por suscripción: el payload cifrado (``web_push_crypto.encrypt_payload``), el
header ``Authorization: vapid t=<JWT>, k=<pública>`` y ``TTL``, ``Urgency`` y ``Topic``. El
``httpx.AsyncClient`` se inyecta (lo arma quien despacha, con timeouts), así los tests usan
``httpx.MockTransport`` sin red.

La respuesta del servicio de push se resume en un ``PushOutcome``:

- ``SENT``: 2xx.
- ``GONE``: 404 o 410, la suscripción ya no existe y hay que borrarla.
- ``RETRY``: 429, 5xx o un error de red. Es pasajero: la suscripción se queda.
- ``FAILED``: cualquier otro 4xx o un endpoint fuera de la lista. La suscripción también se
  queda: un 403 puede ser un cambio de claves VAPID y no dice que el navegador la dio de baja.

Privacidad (regla 4a): el endpoint es una credencial de envío y el texto del aviso es de la
persona. No se loguea ninguno de los dos, solo el status y ``type(exc).__name__``; por eso el
logger ``httpx`` (que en el worker loguea cada URL en INFO) queda en WARNING.
"""

from __future__ import annotations

import logging
import time
from enum import StrEnum

import httpx
from cryptography.hazmat.primitives.asymmetric import ec

from app.integrations.web_push_crypto import (
    VAPID_TOKEN_LIFETIME,
    InvalidKeyError,
    encrypt_payload,
    is_push_endpoint,
    load_vapid_private_key,
    public_key_b64,
    push_origin,
    topic_for,
    validate_subscription_keys,
    vapid_token,
)

logger = logging.getLogger(__name__)
# El access log de httpx lleva la URL entera, que acá es el endpoint de la suscripción.
logging.getLogger("httpx").setLevel(logging.WARNING)

__all__ = ["PUSH_TIMEOUT", "PushOutcome", "WebPushSender"]

# Por pedido: 5 s para conectar y 10 s en total por operación. Un servicio de push caído no
# puede trabar el despacho del minuto.
PUSH_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
# El JWT se renueva una hora antes de vencer.
_TOKEN_MARGIN_S = 3600


class PushOutcome(StrEnum):
    """Qué pasó con un envío a una suscripción."""

    SENT = "sent"
    GONE = "gone"
    RETRY = "retry"
    FAILED = "failed"


def _outcome_for(status_code: int) -> PushOutcome:
    if 200 <= status_code < 300:
        return PushOutcome.SENT
    if status_code in (404, 410):
        return PushOutcome.GONE
    if status_code == 429 or status_code >= 500:
        return PushOutcome.RETRY
    return PushOutcome.FAILED


class WebPushSender:
    """Manda avisos cifrados a suscripciones de Web Push, firmados con VAPID."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        private_key: str,
        subject: str,
    ) -> None:
        self._client = client
        self._private: ec.EllipticCurvePrivateKey = load_vapid_private_key(private_key)
        self._public = public_key_b64(self._private)
        self._subject = subject
        # JWT por origen del servicio de push, con su vencimiento (monotónico).
        self._tokens: dict[str, tuple[str, float]] = {}

    def _authorization(self, endpoint: str) -> str:
        audience = push_origin(endpoint)
        cached = self._tokens.get(audience)
        if cached is None or cached[1] <= time.monotonic():
            token = vapid_token(audience=audience, private_key=self._private, subject=self._subject)
            expires = time.monotonic() + VAPID_TOKEN_LIFETIME.total_seconds() - _TOKEN_MARGIN_S
            cached = (token, expires)
            self._tokens[audience] = cached
        return f"vapid t={cached[0]}, k={self._public}"

    async def send(
        self,
        *,
        endpoint: str,
        p256dh: str,
        auth: str,
        payload: bytes,
        tag: str,
        ttl: int,
        urgency: str = "normal",
    ) -> PushOutcome:
        """Manda ``payload`` a una suscripción y devuelve el resultado."""
        if not is_push_endpoint(endpoint):
            return PushOutcome.FAILED
        try:
            ua_public, auth_secret = validate_subscription_keys(p256dh, auth)
        except InvalidKeyError:
            # Una suscripción guardada con claves que no sirven no va a recibir nunca nada.
            return PushOutcome.GONE
        body = encrypt_payload(payload, ua_public=ua_public, auth_secret=auth_secret)
        headers = {
            "Authorization": self._authorization(endpoint),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(ttl),
            "Urgency": urgency,
            "Topic": topic_for(tag),
        }
        try:
            response = await self._client.post(endpoint, content=body, headers=headers)
        except httpx.HTTPError as exc:
            logger.warning("web push: error de red: %s", type(exc).__name__)
            return PushOutcome.RETRY
        outcome = _outcome_for(response.status_code)
        if outcome is not PushOutcome.SENT:
            logger.info("web push: status=%d outcome=%s", response.status_code, outcome)
        return outcome
