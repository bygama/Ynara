"""Cliente HTTP de Mercado Pago para las suscripciones a Premium (ADR-043).

HTTP plano con ``httpx``, sin el SDK de Mercado Pago. Cuatro operaciones sobre la API de
Suscripciones (``preapproval``), todas con el access token de la cuenta vendedora:

- ``create_preapproval``: suscripción **sin plan** y con ``status: "pending"``. Mercado Pago
  devuelve el ``init_point``, el checkout alojado donde la persona carga la tarjeta: Ynara
  nunca la ve (con ``status: "authorized"`` exigiría un ``card_token_id``).
- ``get_preapproval``: el estado actual de una suscripción.
- ``cancel_preapproval``: la da de baja (``PUT`` con ``status: "cancelled"``, terminal).
- ``get_authorized_payment``: un cobro mensual de una suscripción: a qué ``preapproval_id``
  pertenece y si el pago quedó aprobado.

Y ``verify_webhook_signature``, la firma ``x-signature`` de las notificaciones, con el
``ts`` acotado a 5 minutos.

Todos los pedidos llevan timeout y ``follow_redirects=False``. Los errores se mapean a
códigos estables (``MercadoPagoError.code``) y NUNCA arrastran el texto de Mercado Pago, el
mail del pagador ni el token (regla #4): ``str(exc)`` es solo el código. Nunca se loguea un
cuerpo. El ``httpx.AsyncClient`` se inyecta (lo arma el lifespan o la task de Celery), así
los tests usan ``httpx.MockTransport`` sin red.

Los campos de la respuesta que se leen se parsean a la defensiva: uno que falta o no tiene
la forma esperada queda en ``None``. Del preapproval: ``id``, ``status``,
``external_reference``, ``next_payment_date``, ``init_point`` (solo https y en un host de
Mercado Pago), ``auto_recurring`` (monto, moneda y frecuencia, para saber si es el plan
propio) y ``summarized`` (``charged_quantity`` y ``last_charged_date``: si hubo un cobro).
Del cobro autorizado: ``preapproval_id``, el estado del pago y su fecha. Los de cobro no
están detallados en la doc oficial de Suscripciones: se confirman en el sandbox (ADR-043).
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlsplit

import httpx

logger = logging.getLogger(__name__)

__all__ = [
    "REQUEST_TIMEOUT",
    "WEBHOOK_MAX_SKEW_SECONDS",
    "AuthorizedPayment",
    "MercadoPagoClient",
    "MercadoPagoError",
    "MercadoPagoNotFoundError",
    "MercadoPagoRejectedError",
    "MercadoPagoUnavailableError",
    "Preapproval",
    "is_valid_resource_id",
    "verify_webhook_signature",
]

# Timeout de cada pedido. El de conexión es corto: un Mercado Pago caído no cuelga al usuario
# ni al worker.
REQUEST_TIMEOUT = httpx.Timeout(10.0, connect=5.0)

# Un id de recurso de Mercado Pago (preapproval: 32 hex; cobro: numérico). Se valida antes
# de ponerlo en el path: un ``data.id`` del webhook no puede inyectar ``/`` ni ``..``.
_RESOURCE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")

# Hosts del checkout alojado (``init_point``): el dominio de Mercado Pago (también el de
# sandbox, ``sandbox.mercadopago.com.ar``) o el de Mercado Libre. Otro host no se devuelve a la
# web: sería un redirect abierto si Mercado Pago (o algo en el medio) respondiera otra cosa.
_INIT_POINT_DOMAINS = ("mercadopago.com", "mercadopago.com.ar", "mercadolibre.com")

# Margen del ``ts`` de la firma del webhook contra el reloj propio: más viejo (o más en el
# futuro) es un reenvío de una notificación capturada.
WEBHOOK_MAX_SKEW_SECONDS = 300
# Un ``ts`` mayor que esto está en milisegundos (en segundos sería el año 5138).
_TS_MILLIS_THRESHOLD = 100_000_000_000


def is_valid_resource_id(value: str) -> bool:
    """``True`` si ``value`` tiene la forma de un id de Mercado Pago (seguro en un path)."""
    return bool(_RESOURCE_ID.fullmatch(value))


class MercadoPagoError(Exception):
    """Base de los errores del cliente. ``code`` es estable; el mensaje es solo el código."""

    code = "mercadopago_error"

    def __init__(self) -> None:
        super().__init__(self.code)


class MercadoPagoUnavailableError(MercadoPagoError):
    """Mercado Pago no respondió o respondió con un error transitorio (timeout, 5xx, 429)."""

    code = "mercadopago_unavailable"


class MercadoPagoNotFoundError(MercadoPagoError):
    """El recurso no existe para esta cuenta (404), o el id no tiene forma de id."""

    code = "mercadopago_not_found"


class MercadoPagoRejectedError(MercadoPagoError):
    """Mercado Pago rechazó el pedido (4xx: credencial, datos inválidos) o respondió algo
    que no se puede leer."""

    code = "mercadopago_rejected"


@dataclass(frozen=True, slots=True)
class Preapproval:
    """Lo que Ynara lee de una suscripción de Mercado Pago. Sin el mail del pagador."""

    id: str
    status: str | None
    external_reference: str | None
    next_payment_date: datetime | None
    init_point: str | None
    # ``auto_recurring``: lo que se cobra y cada cuánto.
    amount: Decimal | None = None
    currency_id: str | None = None
    frequency: int | None = None
    frequency_type: str | None = None
    # ``summarized``: cuántos cobros se hicieron y el último.
    charged_quantity: int | None = None
    last_charged_date: datetime | None = None


@dataclass(frozen=True, slots=True)
class AuthorizedPayment:
    """Un cobro mensual de una suscripción: a qué preapproval pertenece y si se aprobó."""

    preapproval_id: str
    approved: bool
    charged_at: datetime | None


def _text(body: dict[str, Any], key: str) -> str | None:
    value = body.get(key)
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    return value if isinstance(value, str) and value else None


def _int(body: dict[str, Any], key: str) -> int | None:
    value = body.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _decimal(body: dict[str, Any], key: str) -> Decimal | None:
    value = body.get(key)
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return None
    try:
        parsed = Decimal(str(value))
    except InvalidOperation:
        return None
    return parsed if parsed.is_finite() else None


def _dict(body: dict[str, Any], key: str) -> dict[str, Any]:
    value = body.get(key)
    return value if isinstance(value, dict) else {}


def _datetime(body: dict[str, Any], key: str) -> datetime | None:
    """Una fecha ISO 8601 con huso; ``None`` si falta, no se lee o no tiene huso."""
    raw = body.get(key)
    if not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def _checkout_url(body: dict[str, Any], key: str) -> str | None:
    """Una URL https en un host de Mercado Pago; ``None`` si no."""
    value = _text(body, key)
    if value is None:
        return None
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username or parts.password:
        return None
    if not any(host == domain or host.endswith(f".{domain}") for domain in _INIT_POINT_DOMAINS):
        return None
    return value


def _parse_preapproval(body: object) -> Preapproval:
    if not isinstance(body, dict):
        raise MercadoPagoRejectedError
    preapproval_id = _text(body, "id")
    if preapproval_id is None or not is_valid_resource_id(preapproval_id):
        raise MercadoPagoRejectedError
    recurring = _dict(body, "auto_recurring")
    summarized = _dict(body, "summarized")
    return Preapproval(
        id=preapproval_id,
        status=_text(body, "status"),
        external_reference=_text(body, "external_reference"),
        next_payment_date=_datetime(body, "next_payment_date"),
        init_point=_checkout_url(body, "init_point"),
        amount=_decimal(recurring, "transaction_amount"),
        currency_id=_text(recurring, "currency_id"),
        frequency=_int(recurring, "frequency"),
        frequency_type=_text(recurring, "frequency_type"),
        charged_quantity=_int(summarized, "charged_quantity"),
        last_charged_date=_datetime(summarized, "last_charged_date"),
    )


def _parse_authorized_payment(body: object) -> AuthorizedPayment | None:
    """El cobro, o ``None`` si no trae un ``preapproval_id`` válido.

    Aprobado si el pago (``payment.status``) es ``approved``. La fecha es la del débito
    (``debit_date``) o, si no viene, la de creación. A confirmar en el sandbox (ADR-043).
    """
    if not isinstance(body, dict):
        raise MercadoPagoRejectedError
    preapproval_id = _text(body, "preapproval_id")
    if preapproval_id is None or not is_valid_resource_id(preapproval_id):
        return None
    payment = _dict(body, "payment")
    return AuthorizedPayment(
        preapproval_id=preapproval_id,
        approved=_text(payment, "status") == "approved",
        charged_at=_datetime(body, "debit_date") or _datetime(body, "date_created"),
    )


class MercadoPagoClient:
    """Cliente de la API de Suscripciones con el ``httpx.AsyncClient`` inyectado."""

    def __init__(self, http: httpx.AsyncClient, *, access_token: str, base_url: str) -> None:
        self._http = http
        self._access_token = access_token
        self._base_url = base_url.rstrip("/")

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> object:
        """Un pedido con el token; devuelve el JSON de un 2xx o levanta un error estable."""
        headers = {"Authorization": f"Bearer {self._access_token}"}
        if idempotency_key is not None:
            headers["X-Idempotency-Key"] = idempotency_key
        try:
            response = await self._http.request(
                method,
                f"{self._base_url}{path}",
                json=json,
                headers=headers,
                timeout=REQUEST_TIMEOUT,
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            logger.warning("mercadopago transport error: %s", type(exc).__name__)
            raise MercadoPagoUnavailableError from None
        status = response.status_code
        if status >= 500 or status == 429:
            logger.warning("mercadopago unavailable: status=%d", status)
            raise MercadoPagoUnavailableError
        if status == 404:
            raise MercadoPagoNotFoundError
        if not 200 <= status < 300:
            # 3xx también: sin redirecciones, una es una respuesta inesperada.
            logger.warning("mercadopago rejected: status=%d", status)
            raise MercadoPagoRejectedError
        try:
            return response.json()
        except ValueError:
            raise MercadoPagoRejectedError from None

    async def create_preapproval(
        self,
        *,
        external_reference: str,
        payer_email: str,
        amount_ars: int,
        back_url: str,
        reason: str,
    ) -> Preapproval:
        """Crea una suscripción mensual sin plan, ``pending``, con checkout alojado.

        ``payer_email`` es obligatorio para Mercado Pago y tiene que ser el de la cuenta de
        Mercado Pago que paga: si no coincide, Mercado Pago rechaza el pago. La clave de
        idempotencia es el ``external_reference``: un reintento no crea otra.
        """
        body = {
            "reason": reason,
            "external_reference": external_reference,
            "payer_email": payer_email,
            "auto_recurring": {
                "frequency": 1,
                "frequency_type": "months",
                "transaction_amount": amount_ars,
                "currency_id": "ARS",
            },
            "back_url": back_url,
            "status": "pending",
        }
        result = await self._request(
            "POST", "/preapproval", json=body, idempotency_key=external_reference
        )
        return _parse_preapproval(result)

    async def get_preapproval(self, preapproval_id: str) -> Preapproval:
        """El estado actual de una suscripción."""
        if not is_valid_resource_id(preapproval_id):
            raise MercadoPagoNotFoundError
        return _parse_preapproval(await self._request("GET", f"/preapproval/{preapproval_id}"))

    async def cancel_preapproval(self, preapproval_id: str) -> Preapproval:
        """Da de baja una suscripción (``cancelled`` es terminal en Mercado Pago)."""
        if not is_valid_resource_id(preapproval_id):
            raise MercadoPagoNotFoundError
        result = await self._request(
            "PUT", f"/preapproval/{preapproval_id}", json={"status": "cancelled"}
        )
        return _parse_preapproval(result)

    async def get_authorized_payment(self, payment_id: str) -> AuthorizedPayment | None:
        """Un cobro de suscripción; ``None`` si no trae ``preapproval_id``."""
        if not is_valid_resource_id(payment_id):
            raise MercadoPagoNotFoundError
        return _parse_authorized_payment(
            await self._request("GET", f"/authorized_payments/{payment_id}")
        )


def _signature_parts(header: str) -> dict[str, str]:
    """``ts=…,v1=…`` a un dict; ignora lo que no tenga la forma ``clave=valor``."""
    parts: dict[str, str] = {}
    for chunk in header.split(","):
        key, sep, value = chunk.partition("=")
        if sep:
            parts[key.strip()] = value.strip()
    return parts


def _fresh(ts: str, now: datetime) -> bool:
    """``True`` si ``ts`` (epoch en segundos o milisegundos) está cerca de ``now``."""
    if not ts.isdigit() or len(ts) > 16:
        return False
    value = int(ts)
    seconds = value / 1000 if value > _TS_MILLIS_THRESHOLD else value
    return abs(now.timestamp() - seconds) <= WEBHOOK_MAX_SKEW_SECONDS


def verify_webhook_signature(
    *,
    secret: str,
    x_signature: str | None,
    x_request_id: str | None,
    data_id: str | None,
    now: datetime | None = None,
) -> bool:
    """Si la notificación la firmó Mercado Pago con ``secret`` (ADR-043 D5).

    El header ``x-signature`` trae ``ts=<epoch>,v1=<hmac>``. Se firma el manifest
    ``id:{data.id en minúsculas};request-id:{x-request-id};ts:{ts};`` (omitiendo la parte
    que falte) con HMAC-SHA256 en hex, y se compara en tiempo constante. Sin secreto, sin
    ``ts`` o sin ``v1``, es inválida. Con ``now``, además, un ``ts`` (en segundos o en
    milisegundos) a más de ``WEBHOOK_MAX_SKEW_SECONDS`` del reloj propio es inválido: frena el
    reenvío de una notificación capturada. El formato y la unidad del ``ts`` no están en la
    doc oficial de Suscripciones: hay que confirmarlos en el sandbox antes de prender el cobro.
    """
    if not secret or not x_signature:
        return False
    parts = _signature_parts(x_signature)
    ts = parts.get("ts")
    v1 = parts.get("v1")
    if not ts or not v1:
        return False
    if now is not None and not _fresh(ts, now):
        return False
    manifest = ""
    if data_id:
        manifest += f"id:{data_id.lower()};"
    if x_request_id:
        manifest += f"request-id:{x_request_id};"
    manifest += f"ts:{ts};"
    expected = hmac.new(secret.encode(), manifest.encode(), hashlib.sha256).hexdigest()
    # En bytes: ``compare_digest`` con un ``str`` no ASCII levanta en vez de dar ``False``.
    return hmac.compare_digest(expected.encode(), v1.lower().encode("utf-8", "replace"))
