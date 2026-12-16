"""Avisos por Web Push (ADR-042): ``/v1/push/config``, ``/v1/push/subscriptions``,
``/v1/push/test`` y ``/v1/push/actions``.

La web pide la clave pública VAPID, suscribe el navegador con ella y manda la
suscripción acá; los despachos de ``app/workflows/`` le mandan los avisos.

Decisiones de diseño:

(1) **Aislamiento por el ``user_id`` del JWT.** La suscripción queda a nombre de quien la
    manda; un endpoint que ya era de otra cuenta se re-asigna (es el mismo navegador con
    otra sesión), igual que ``/v1/devices``. El ``DELETE`` solo borra las propias.

(2) **El endpoint va por body**, nunca en la URL (regla 4a): es una credencial de envío.

(3) **``DELETE`` idempotente**: siempre 204, exista o no, sea propia o ajena (sin oráculo).

(4) **Sin claves VAPID** los avisos están apagados: ``config`` da ``public_key: null``, la
    suscripción se guarda igual (sirve en cuanto haya claves) y ``test`` da ``sent: 0``.

(5) **Rate limit en ``test``** (manda un aviso a cada dispositivo). Suscribir y borrar son
    writes baratos sobre filas propias, con el tope de dispositivos por usuario.

(6) **``actions`` sin sesión.** Lo llama el service worker cuando la persona toca un botón
    del aviso de un recordatorio, y puede no haber sesión abierta: la autorización es el
    token de acción (``app/core/push_action_token.py``), de un solo uso, que viajó dentro
    del payload cifrado. Rate limit por IP. 401 si el token no sirve (firma, ``aud``,
    vencido), 410 si ya se usó, 404 si el recordatorio ya no existe o no es del dueño del
    token, 503 si Redis no está (el uso único falla cerrado). Si aplicar el botón falla
    (la DB), se suelta el ``jti`` y el mismo token sirve otra vez. El token nunca se loguea.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request, Response, status

from app.api.v1._http import service_unavailable, too_many_requests
from app.core.client_ip import parse_ip_networks, resolve_client_ip
from app.core.config import get_settings
from app.core.deps import CurrentUser, DbSession, TokenStoreDep
from app.core.push_action_token import InvalidPushActionTokenError, verify_push_action_token
from app.core.ratelimit import check_push_action_rate_limit, check_push_test_rate_limit
from app.core.token_store import TokenStoreUnavailableError
from app.schemas.push import (
    PushActionIn,
    PushConfigOut,
    PushSubscriptionIn,
    PushTestOut,
    PushUnsubscribeIn,
)
from app.services.devices import DeviceTokenStore, TooManyDeviceTokensError, delete_endpoints
from app.services.notifications import PushMessage, open_notifier
from app.services.push_actions import apply_push_action

router = APIRouter()

_TOO_MANY_DEVICES_DETAIL = "demasiados dispositivos registrados"
_INVALID_ACTION_DETAIL = "el botón del aviso ya no sirve"
_USED_ACTION_DETAIL = "el botón del aviso ya se usó"
_REMINDER_GONE_DETAIL = "recordatorio no encontrado"
_ACTION_CLAIM_PREFIX = "push:action:jti:"

# El aviso de prueba (contrato con la web): lleva a «Vos», que vive en ``/tu``.
TEST_MESSAGE = PushMessage(
    title="Ynara",
    body="Así te van a llegar los avisos.",
    url="/tu",
    tag="test",
    ttl=300,
    urgency="high",
)


@router.get("/push/config", response_model=PushConfigOut)
async def push_config(_user_id: CurrentUser) -> PushConfigOut:
    """La clave pública VAPID (base64url, punto sin comprimir) o ``null`` sin claves."""
    settings = get_settings()
    return PushConfigOut(public_key=settings.vapid_public_key or None)


@router.post("/push/subscriptions", status_code=status.HTTP_204_NO_CONTENT)
async def subscribe(
    payload: PushSubscriptionIn, session: DbSession, user_id: CurrentUser
) -> Response:
    """Guarda (upsert por endpoint) la suscripción del navegador. 204.

    429 si la persona ya tiene ``MAX_DEVICE_TOKENS_PER_USER`` dispositivos y este es nuevo.
    """
    store = DeviceTokenStore(session, user_id)
    try:
        await store.subscribe_web(
            endpoint=payload.endpoint, p256dh=payload.keys.p256dh, auth=payload.keys.auth
        )
    except TooManyDeviceTokensError:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=_TOO_MANY_DEVICES_DETAIL
        ) from None
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/push/subscriptions", status_code=status.HTTP_204_NO_CONTENT)
async def unsubscribe(
    payload: PushUnsubscribeIn, session: DbSession, user_id: CurrentUser
) -> Response:
    """Borra la suscripción si es del usuario. Siempre 204 (idempotente)."""
    await DeviceTokenStore(session, user_id).unsubscribe_web(payload.endpoint)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/push/test", response_model=PushTestOut, status_code=status.HTTP_202_ACCEPTED)
async def send_test(session: DbSession, user_id: CurrentUser, store: TokenStoreDep) -> PushTestOut:
    """Manda el aviso de prueba a las suscripciones del usuario. ``sent`` = a cuántas llegó.

    Las que el servicio de push da por muertas (404/410) se borran. 429 con ``Retry-After``
    si se pasa del rate limit.
    """
    settings = get_settings()
    if not await check_push_test_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.push_test_window_seconds)

    targets = await DeviceTokenStore(session, user_id).web_push_targets()
    if not targets:
        return PushTestOut(sent=0)
    async with open_notifier(settings) as notifier:
        report = await notifier.send(targets=targets, message=TEST_MESSAGE)
    if report.gone:
        await delete_endpoints(session, report.gone)
        await session.commit()
    return PushTestOut(sent=report.sent)


def _client_ip(request: Request) -> str:
    """La IP real del cliente para el rate limit, con la misma resolución que ``/v1/auth``."""
    settings = get_settings()
    return resolve_client_ip(
        request.client.host if request.client else "unknown",
        request.headers.get(settings.real_ip_header),
        trusted_networks=parse_ip_networks(tuple(settings.trusted_proxy_ips)),
    )


@router.post("/push/actions", status_code=status.HTTP_204_NO_CONTENT)
async def push_action(
    payload: PushActionIn, request: Request, session: DbSession, store: TokenStoreDep
) -> Response:
    """Un botón del aviso de un recordatorio («Hecho» o «En 10 minutos»). 204.

    Sin sesión: el token de acción del aviso es la autorización (ver la decisión 6).
    """
    settings = get_settings()
    # El token se verifica antes del rate limit (es un HMAC, barato): los tokens que no
    # sirven cuentan en un bucket por IP y los válidos en uno por usuario. Así, quien manda
    # basura (o el proxy, si la IP real no llega) no deja con 429 los botones de nadie.
    try:
        claims = verify_push_action_token(payload.token, settings=settings)
    except InvalidPushActionTokenError:
        if not await check_push_action_rate_limit(store, key=f"ip:{_client_ip(request)}"):
            raise too_many_requests(settings.push_action_window_seconds) from None
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail=_INVALID_ACTION_DETAIL
        ) from None
    if not await check_push_action_rate_limit(store, key=f"user:{claims.user_id}"):
        raise too_many_requests(settings.push_action_window_seconds)

    now = datetime.now(UTC)
    ttl = max(1, int((claims.expires_at - now).total_seconds()))
    key = f"{_ACTION_CLAIM_PREFIX}{claims.jti}"
    try:
        claimed = await store.claim_flag(key, ttl_seconds=ttl)
    except TokenStoreUnavailableError:
        raise service_unavailable() from None
    if not claimed:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail=_USED_ACTION_DETAIL)

    try:
        found = await apply_push_action(
            session,
            user_id=claims.user_id,
            reminder_id=claims.reminder_id,
            action=payload.action,
            now=now,
        )
        if found:
            await session.commit()
    except BaseException:
        # No se aplicó (también si se cancela el pedido): el mismo botón se puede volver a
        # tocar.
        await store.delete(key)
        raise
    if not found:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_REMINDER_GONE_DETAIL)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
