"""Endpoints del plan y el cobro con Mercado Pago (``/v1/billing/*``, ADR-043).

Capa FINA sobre ``app/services/billing.py``. Todas con sesión salvo el webhook.

- ``GET /billing/me``: el plan, la suscripción y el uso de hoy. Responde igual con el cobro
  apagado (``billing_enabled: false``) y nunca le habla a Mercado Pago.
- ``POST /billing/checkout``: crea la suscripción y devuelve el ``init_point``.
- ``POST /billing/sync``: vuelve a pedir el estado a Mercado Pago (la web lo llama al volver
  del checkout) y responde como ``/me``.
- ``POST /billing/cancel``: la baja, en un paso (Res. 316/2018).
- ``POST /billing/webhooks/mercadopago``: la notificación de Mercado Pago. Rate-limit por
  IP → firma (``x-signature``, con el ``ts`` a menos de 5 minutos) → una sola vez por
  ``x-request-id`` → re-pedido del recurso a la API → aplicar. Nunca se le cree al cuerpo.

``BILLING_ENABLED`` decide solo las altas: apagado, el checkout responde 404
``billing_disabled``. La baja, ``/sync`` y el webhook dependen de las credenciales: con
ellas siguen andando para las suscripciones que ya existen; sin ellas responden 404.
Errores: ``detail`` con ``code`` y ``message`` (el 429 del rate-limit es el del resto de la
API). Nada del mail, del token ni de lo que respondió Mercado Pago en errores ni logs
(regla #4a).
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status

from app.api.v1._http import too_many_requests
from app.core.client_ip import parse_ip_networks, resolve_client_ip
from app.core.config import get_settings
from app.core.deps import CurrentUser, DbSession, MercadoPagoClientDep, TokenStoreDep
from app.core.ratelimit import (
    BILLING_WEBHOOK_WINDOW_SECONDS,
    check_billing_rate_limit,
    check_billing_webhook_rate_limit,
)
from app.core.token_store import TokenStore, TokenStoreUnavailableError
from app.integrations.mercadopago import (
    MercadoPagoClient,
    MercadoPagoError,
    MercadoPagoUnavailableError,
    is_valid_resource_id,
    verify_webhook_signature,
)
from app.schemas.billing import BillingMeOut, CheckoutIn, CheckoutOut
from app.services.billing import (
    CheckoutInProgressError,
    NoActiveSubscriptionError,
    PayerEmailRequiredError,
    SubscriptionActiveError,
    billing_overview,
    cancel_subscriptions,
    handle_webhook,
    start_checkout,
    sync_subscriptions,
)

router = APIRouter()
logger = logging.getLogger(__name__)

# Códigos y mensajes de error, para mostrarle a la persona. Neutros (regla #4a).
_DISABLED = ("billing_disabled", "Todavía no se puede pagar Premium.")
_ACTIVE = ("subscription_active", "Ya tenés una suscripción activa a Premium.")
_IN_PROGRESS = ("checkout_in_progress", "Ya estamos preparando tu pago. Probá en unos segundos.")
_NO_ACTIVE = ("no_active_subscription", "No tenés una suscripción para dar de baja.")
_EMAIL_REQUIRED = (
    "payer_email_required",
    "Necesitamos el mail de tu cuenta de Mercado Pago para seguir.",
)
_PROVIDER = (
    "billing_provider_error",
    "Mercado Pago no respondió como esperábamos. Probá de nuevo en un rato.",
)
_INVALID_SIGNATURE = ("invalid_signature", "Firma inválida.")
_WEBHOOK_UNAVAILABLE = ("billing_provider_unavailable", "Mercado Pago no respondió.")


def _error(status_code: int, error: tuple[str, str]) -> HTTPException:
    code, message = error
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


# Una notificación ya procesada (por ``x-request-id``) se reconoce sin volver a aplicarla.
_WEBHOOK_SEEN_PREFIX = "billing:webhook:seen:"
_WEBHOOK_SEEN_TTL_SECONDS = 600


def _require_checkout(client: MercadoPagoClient | None) -> MercadoPagoClient:
    """Las altas: el cliente si el cobro está prendido; si no, 404 ``billing_disabled``."""
    if not get_settings().billing_enabled or client is None:
        raise _error(status.HTTP_404_NOT_FOUND, _DISABLED)
    return client


def _require_provider(client: MercadoPagoClient | None) -> MercadoPagoClient:
    """Baja, sync y webhook: el cliente si hay credenciales (aunque el cobro esté apagado,
    para las suscripciones que ya existen); si no, 404 ``billing_disabled``."""
    if client is None:
        raise _error(status.HTTP_404_NOT_FOUND, _DISABLED)
    return client


def _client_ip(request: Request) -> str:
    settings = get_settings()
    return resolve_client_ip(
        request.client.host if request.client else "unknown",
        request.headers.get(settings.real_ip_header),
        trusted_networks=parse_ip_networks(tuple(settings.trusted_proxy_ips)),
    )


@router.get("/billing/me", response_model=BillingMeOut)
async def billing_me(
    session: DbSession, user_id: CurrentUser, store: TokenStoreDep
) -> BillingMeOut:
    """El plan, la suscripción que se muestra y el uso de hoy."""
    return await billing_overview(
        session, user_id=user_id, store=store, settings=get_settings(), now=datetime.now(UTC)
    )


@router.post("/billing/checkout", response_model=CheckoutOut, status_code=status.HTTP_201_CREATED)
async def billing_checkout(
    body: CheckoutIn,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    client: MercadoPagoClientDep,
) -> CheckoutOut:
    """Crea la suscripción ``pending`` en Mercado Pago y devuelve el checkout alojado.

    404 con el cobro apagado o sin credenciales, 429 rate-limit, 422 ``payer_email_required``, 409
    ``subscription_active`` o ``checkout_in_progress``, 502 ``billing_provider_error``.
    """
    mp = _require_checkout(client)
    settings = get_settings()
    if not await check_billing_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.billing_checkout_window_seconds)
    try:
        init_point = await start_checkout(
            session,
            user_id=user_id,
            payer_email=str(body.payer_email) if body.payer_email is not None else None,
            client=mp,
            store=store,
            settings=settings,
            now=datetime.now(UTC),
        )
    except PayerEmailRequiredError:
        raise _error(status.HTTP_422_UNPROCESSABLE_CONTENT, _EMAIL_REQUIRED) from None
    except SubscriptionActiveError:
        await session.commit()
        raise _error(status.HTTP_409_CONFLICT, _ACTIVE) from None
    except CheckoutInProgressError:
        raise _error(status.HTTP_409_CONFLICT, _IN_PROGRESS) from None
    except MercadoPagoError as exc:
        # Lo que ya se dio de baja allá (y la fila nueva, cancelada) queda registrado.
        await session.commit()
        logger.warning("billing checkout: user=%s error=%s", user_id, exc.code)
        raise _error(status.HTTP_502_BAD_GATEWAY, _PROVIDER) from None
    await session.commit()
    return CheckoutOut(init_point=init_point)


@router.post("/billing/sync", response_model=BillingMeOut)
async def billing_sync(
    session: DbSession, user_id: CurrentUser, store: TokenStoreDep, client: MercadoPagoClientDep
) -> BillingMeOut:
    """Pide a Mercado Pago el estado de las suscripciones vivas, lo aplica y responde ``/me``."""
    mp = _require_provider(client)
    settings = get_settings()
    if not await check_billing_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.billing_checkout_window_seconds)
    now = datetime.now(UTC)
    try:
        await sync_subscriptions(session, user_id=user_id, client=mp, settings=settings, now=now)
    except MercadoPagoError as exc:
        logger.warning("billing sync: user=%s error=%s", user_id, exc.code)
        raise _error(status.HTTP_502_BAD_GATEWAY, _PROVIDER) from None
    await session.commit()
    return await billing_overview(session, user_id=user_id, store=store, settings=settings, now=now)


@router.post("/billing/cancel", status_code=status.HTTP_204_NO_CONTENT)
async def billing_cancel(
    session: DbSession, user_id: CurrentUser, client: MercadoPagoClientDep
) -> Response:
    """La baja, en un paso. ``premium_until`` no cambia: el período pagado sigue.

    404 sin credenciales o sin suscripción viva, 502 si Mercado Pago falla.
    """
    mp = _require_provider(client)
    try:
        await cancel_subscriptions(
            session, user_id=user_id, client=mp, settings=get_settings(), now=datetime.now(UTC)
        )
    except NoActiveSubscriptionError:
        raise _error(status.HTTP_404_NOT_FOUND, _NO_ACTIVE) from None
    except MercadoPagoError as exc:
        # Las que ya se dieron de baja allá quedan registradas.
        await session.commit()
        logger.warning("billing cancel: user=%s error=%s", user_id, exc.code)
        raise _error(status.HTTP_502_BAD_GATEWAY, _PROVIDER) from None
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _webhook_topic(request: Request, body: bytes) -> str | None:
    """El tipo de la notificación: del query string o, si no viene, del cuerpo.

    Solo decide qué recurso re-pedir: el estado nunca sale del cuerpo.
    """
    topic = request.query_params.get("type") or request.query_params.get("topic")
    if topic:
        return topic
    try:
        parsed: Any = json.loads(body) if body else None
    except ValueError:
        return None
    value = parsed.get("type") if isinstance(parsed, dict) else None
    return value if isinstance(value, str) else None


async def _claim_request_id(store: TokenStore, request_id: str | None) -> str | None:
    """Marca el ``x-request-id`` como visto (``SET NX``, 10 minutos).

    Devuelve la key si este pedido la tomó, ``""`` si ya estaba (repetido) y ``None`` si no
    hay id o Redis no responde: ahí se sigue igual (re-pedir y aplicar es idempotente).
    """
    if not request_id or not is_valid_resource_id(request_id):
        return None
    key = f"{_WEBHOOK_SEEN_PREFIX}{request_id}"
    try:
        claimed = await store.claim_flag(key, ttl_seconds=_WEBHOOK_SEEN_TTL_SECONDS)
    except TokenStoreUnavailableError:
        return None
    return key if claimed else ""


async def _release(store: TokenStore, seen_key: str | None) -> None:
    if seen_key:
        await store.delete(seen_key)


@router.post("/billing/webhooks/mercadopago", status_code=status.HTTP_200_OK)
async def mercadopago_webhook(
    request: Request, session: DbSession, client: MercadoPagoClientDep, store: TokenStoreDep
) -> Response:
    """Notificación de Mercado Pago (sin sesión).

    404 sin credenciales o sin ``MP_WEBHOOK_SECRET``. 429 si una IP pasa el tope. 401
    ``invalid_signature`` si la firma no valida o el ``ts`` está a más de 5 minutos. Con firma
    válida, 200 siempre que no haya un error transitorio de Mercado Pago, aunque el recurso
    no sea nuestro o ya se haya procesado ese ``x-request-id`` (ack). Si Mercado Pago no
    responde al re-pedido, 503: así reintenta la notificación (la reconciliación diaria es
    la red de abajo).
    """
    mp = _require_provider(client)
    settings = get_settings()
    secret = settings.mp_webhook_secret.get_secret_value()
    if not secret:
        raise _error(status.HTTP_404_NOT_FOUND, _DISABLED)
    if not await check_billing_webhook_rate_limit(store, ip=_client_ip(request)):
        raise too_many_requests(BILLING_WEBHOOK_WINDOW_SECONDS)
    data_id = request.query_params.get("data.id")
    request_id = request.headers.get("x-request-id")
    if not verify_webhook_signature(
        secret=secret,
        x_signature=request.headers.get("x-signature"),
        x_request_id=request_id,
        data_id=data_id,
        now=datetime.now(UTC),
    ):
        logger.warning("billing webhook: firma inválida")
        raise _error(status.HTTP_401_UNAUTHORIZED, _INVALID_SIGNATURE)
    if data_id is not None and not is_valid_resource_id(data_id):
        # Firmado, pero sin forma de id: no hay nada que re-pedir (y no va a un path).
        return Response(status_code=status.HTTP_200_OK)
    seen_key = await _claim_request_id(store, request_id)
    if seen_key == "":
        logger.info("billing webhook: repetido")
        return Response(status_code=status.HTTP_200_OK)
    topic = _webhook_topic(request, await request.body())
    try:
        outcome = await handle_webhook(
            session,
            topic=topic,
            data_id=data_id,
            client=mp,
            settings=settings,
            now=datetime.now(UTC),
        )
        await session.commit()
    except MercadoPagoUnavailableError:
        logger.warning("billing webhook: mercadopago no respondió")
        await _release(store, seen_key)
        raise _error(status.HTTP_503_SERVICE_UNAVAILABLE, _WEBHOOK_UNAVAILABLE) from None
    except MercadoPagoError as exc:
        # Un rechazo no se arregla reintentando: ack, y la reconciliación vuelve a mirar.
        logger.warning("billing webhook: error=%s", exc.code)
        return Response(status_code=status.HTTP_200_OK)
    except Exception:
        # Si no se aplicó, el reintento de Mercado Pago (mismo ``x-request-id``) tiene que
        # poder procesarse.
        await _release(store, seen_key)
        raise
    logger.info("billing webhook: applied=%s", outcome.applied)
    return Response(status_code=status.HTTP_200_OK)
