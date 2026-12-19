"""Perfil del usuario: ``PATCH``/``DELETE /v1/users/me``, ``GET /v1/users/me/export`` y
``POST /v1/users/me/delete-challenge``.

Escritura parcial del propio perfil (``display_name``, ``onboarding_completed``,
``time_zone``, ``retention_sensitive_days`` y los ajustes de ``preferences``, mergeados).
Es la identidad **PROPIA** (``CurrentUser`` del
JWT), no un recurso ajeno: el ``GET`` de la identidad vive en ``/v1/auth/me``;
acá va la edición. Sin migración (las columnas ya existen) y sobre la tabla
``users`` (operativa, **no** sagrada — regla #3 no aplica).

El export completo de la cuenta (perfil + memoria + sesiones + turnos vivos + agenda +
tareas + recordatorios + dispositivos) lo arma ``AccountExportService``
(``app/services/account_export.py``); acá queda solo lo HTTP: rate-limit, 401 si la
identidad caducó y el header de descarga.

El borrado de la cuenta (``DELETE /v1/users/me``) es inmediato y total: un solo
``DELETE`` sobre ``users`` y la base borra el resto por ``ON DELETE CASCADE`` (memoria,
sesiones, turnos, agenda, tareas, recordatorios, dispositivos, uso del modelo
(``llm_usage_daily``), ``admin_audit`` y también ``audit_log``: privacidad > compliance
forense, ver ``app/models/audit.py``). Una cuenta sin contraseña unida a Google lo confirma
con un ID token nuevo de Google, pedido con el ``nonce`` del desafío (ADR-032 D6).
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import secrets
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select

from app.api.v1._http import service_unavailable, too_many_requests
from app.core.config import get_settings
from app.core.deps import (
    UNAUTHORIZED_DETAIL,
    CurrentClaims,
    CurrentUser,
    DbSession,
    GoogleCalendarClientDep,
    GoogleVerifierDep,
    MercadoPagoClientDep,
    TokenStoreDep,
    get_embedder,
    get_reranker,
)
from app.core.google_id_token import (
    GoogleIdTokenVerifier,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
    single_use_ttl,
)
from app.core.ratelimit import check_account_delete_rate_limit, check_memory_export_rate_limit
from app.core.security import (
    SID_CLAIM,
    refresh_ttl_seconds,
    ttl_from_exp,
    verify_password,
)
from app.core.token_store import TokenStore, TokenStoreUnavailableError
from app.integrations.mercadopago import MercadoPagoError
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.models.user import User
from app.schemas.user import AccountDeleteRequest, DeleteChallengeOut, UserOut, UserUpdate
from app.services.account_export import AccountExportService, AccountNotFoundError
from app.services.billing import BillingUnavailableError, cancel_for_account_deletion
from app.services.google_calendar import GoogleCalendarService
from app.services.preferences import merge_preferences
from app.services.reminders import move_series_to_zone

logger = logging.getLogger(__name__)

router = APIRouter()

# Detail del 403 del borrado con la contraseña mal. Estático y sin eco (regla #4). No es
# un 401: el front trata el 401 como sesión vencida y cerraría la sesión.
_DELETE_FORBIDDEN_DETAIL = "contrasena incorrecta"
# Detail del 403 cuando la confirmación con Google no sirve (token inválido, de otra
# cuenta, sin el desafío vigente) o la cuenta no confirma con Google. Mismo criterio.
_DELETE_GOOGLE_FORBIDDEN_DETAIL = "confirmacion con google invalida"

# Vida del desafío del borrado con Google (ADR-032 D6): lo que tarda la persona en elegir
# su cuenta en la ventana de Google.
DELETE_CHALLENGE_TTL_SECONDS = 300

# Margen de la marca de usuario revocado por encima de la vida del access. Cubre un
# refresh que leyó la fila justo antes del commit del borrado y emitió su access después
# de escrita la marca: ese access vence hasta unos instantes más tarde que la marca.
USER_REVOCATION_MARGIN_SECONDS = 300

EmbedderDep = Annotated[EmbeddingClient, Depends(get_embedder)]
RerankerDep = Annotated[Reranker, Depends(get_reranker)]

# Nombre del archivo que propone el header de descarga del export de la cuenta.
_ACCOUNT_EXPORT_FILENAME = "ynara-account-export.json"


def _unauthorized() -> HTTPException:
    """401 de identidad propia caduca (mismo shape que ``/v1/auth/me``)."""
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _google_forbidden() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN, detail=_DELETE_GOOGLE_FORBIDDEN_DETAIL
    )


def _confirms_with_google(user: User) -> bool:
    """Una cuenta sin contraseña y unida a Google confirma el borrado con Google (D6)."""
    return user.password_hash is None and user.google_sub is not None


async def _confirm_with_google(
    user: User,
    credential: str,
    verifier: GoogleIdTokenVerifier | None,
    store: TokenStore,
) -> None:
    """Confirma el borrado con un ID token nuevo de Google (ADR-032 D6), o levanta.

    403 si la cuenta no confirma con Google, si el token no es válido, si es de otra
    cuenta de Google o si no trae el desafío vigente de este usuario. 503 sin el
    verificador, sin las claves de Google o sin Redis: no se puede confirmar, y no es
    culpa de quien pide. El desafío se consume una sola vez y el ``jti`` queda marcado,
    así el token tampoco sirve después para ``POST /v1/auth/google``.
    """
    if not _confirms_with_google(user):
        raise _google_forbidden()
    if verifier is None:
        raise service_unavailable()
    try:
        identity = await verifier.verify(credential)
    except InvalidGoogleTokenError as exc:
        raise _google_forbidden() from exc
    except GoogleKeysUnavailableError as exc:
        raise service_unavailable() from exc
    # En bytes: con ``str``, ``compare_digest`` levanta ante cualquier carácter no ASCII.
    google_sub = (user.google_sub or "").encode()
    if identity.nonce is None or not hmac.compare_digest(identity.sub.encode(), google_sub):
        raise _google_forbidden()
    try:
        consumed = await store.consume_delete_challenge(str(user.id), identity.nonce)
        if not consumed:
            raise _google_forbidden()
        first_use = await store.claim_google_token(
            identity.jti, ttl_seconds=single_use_ttl(identity)
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    if not first_use:
        raise _google_forbidden()


@router.patch("/users/me", response_model=UserOut, status_code=status.HTTP_200_OK)
async def update_me(
    payload: UserUpdate,
    session: DbSession,
    user_id: CurrentUser,
) -> UserOut:
    """Update parcial del perfil propio. 200 con el ``UserOut`` actualizado.

    - ``user_id`` sale del JWT (``CurrentUser``): 401 si el token falta / es
      inválido / expiró (lo resuelve ``get_current_user`` antes de entrar acá).
    - Solo se tocan los campos **enviados con valor no nulo** (``exclude_none``):
      un PATCH sin campos es un no-op idempotente y NO se puede pisar con ``null``
      un campo NOT NULL (``onboarding_completed`` / ``retention_sensitive_days``).
      Los rangos los valida ``UserUpdate`` (``display_name`` ≤40,
      ``retention_sensitive_days`` 30-365, ``time_zone`` IANA → 422 si no).
    - ``preferences`` (``PreferencesPatch``, ``extra=forbid``) se MERGEA sobre
      ``users.preferences``: cambia solo lo que viene (``a11y`` campo por campo) y deja
      el resto (``interested_modes`` del onboarding incluido). Clave desconocida → 422.
    - 401 (no 404) si el ``sub`` válido ya no tiene fila: es la identidad PROPIA
      caduca, mismo criterio que ``/v1/auth/me`` (re-autenticarse).
    - **Sin rate-limit** (a diferencia de sessions/memory, que sí lo tienen): es un
      write de bajo costo sobre la PROPIA fila (un UPDATE puntual), sin vector de
      enumeración ni de DoS (no escanea ni dispara trabajo caro). Omisión
      deliberada; si se quisiera cobertura uniforme con el resto de los endpoints
      autenticados, sumar un bucket por ``user_id`` (patrón
      ``check_sessions_rate_limit``) es trivial.

    Regla #4: ``UserOut`` nunca expone ``password_hash`` (no es campo del schema).
    """
    if payload.preferences is None and payload.time_zone is None:
        user = await session.get(User, user_id)
    else:
        # El merge lee y reescribe la columna: dos PATCH simultáneos (un toggle de tema y
        # uno de voz) se pisarían. FOR UPDATE los ordena, y populate_existing hace que el
        # segundo mergee sobre lo que dejó el primero y no sobre el identity map. Con el huso,
        # igual: los recordatorios que se repiten se corren desde el huso anterior. Con
        # ``key_share`` no frena los INSERT con FK a ``users``: el despacho toma un
        # recordatorio y después inserta la fila del día, y se interbloquearían.
        user = await session.scalar(
            select(User)
            .where(User.id == user_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    if user is None:
        raise _unauthorized()

    # ``preferences`` no se asigna tal cual: se MERGEA sobre la columna (solo cambia lo que
    # viene, ``a11y`` campo por campo, y no pisa ``interested_modes``).
    updates = payload.model_dump(exclude_none=True, exclude={"preferences"})
    zone = updates.get("time_zone")
    if zone is not None and zone != user.time_zone:
        await move_series_to_zone(
            session, user_id, old=user.time_zone, new=zone, now=datetime.now(UTC)
        )
    for field, value in updates.items():
        setattr(user, field, value)
    if payload.preferences is not None:
        user.preferences = merge_preferences(user.preferences, payload.preferences)

    await session.commit()
    await session.refresh(user)
    return UserOut.model_validate(user)


@router.post(
    "/users/me/delete-challenge",
    response_model=DeleteChallengeOut,
    status_code=status.HTTP_200_OK,
)
async def create_delete_challenge(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    verifier: GoogleVerifierDep,
) -> DeleteChallengeOut:
    """Pide el desafío para confirmar el borrado con Google (ADR-032 D6). 200 ``{nonce}``.

    - Solo para una cuenta que confirma con Google (sin contraseña, con ``google_sub``):
      las demás reciben **403**, como el borrado.
    - Sin ``GOOGLE_CLIENT_ID`` (sin verificador): **503**, porque el borrado tampoco podría
      confirmarse.
    - El ``nonce`` (``secrets.token_urlsafe``) se guarda en Redis por
      ``DELETE_CHALLENGE_TTL_SECONDS`` y reemplaza al anterior. Sin Redis: **503**.
    - 401 si el token falta / es inválido o si el ``sub`` ya no tiene fila.
    - Sin rate-limit: es un ``SET`` sobre una sola key por usuario, que se pisa. El
      intento de borrado sí cuenta en su bucket.
    """
    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()
    if not _confirms_with_google(user):
        raise _google_forbidden()
    if verifier is None:
        raise service_unavailable()
    nonce = secrets.token_urlsafe(32)
    try:
        await store.put_delete_challenge(
            str(user_id), nonce, ttl_seconds=DELETE_CHALLENGE_TTL_SECONDS
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    return DeleteChallengeOut(nonce=nonce)


@router.delete("/users/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(
    body: AccountDeleteRequest,
    session: DbSession,
    user_id: CurrentUser,
    claims: CurrentClaims,
    store: TokenStoreDep,
    verifier: GoogleVerifierDep,
    calendar_client: GoogleCalendarClientDep,
    mercadopago_client: MercadoPagoClientDep,
) -> Response:
    """Borra la cuenta propia y todo lo que cuelga de ella. 204 No Content.

    - Confirmación (``AccountDeleteRequest``, exactamente uno de los dos; ADR-032 D6):
      - ``password``: la contraseña ACTUAL, verificada con bcrypt igual que el login
        (``verify_password``, fuera del event loop como en ``authenticate_user``). Si no coincide →
        **403** con un ``detail`` neutro y NO se borra nada. Una cuenta sin
        ``password_hash`` también da 403. No es 401 a propósito: el front trata el 401
        como sesión vencida.
      - ``google_credential``: solo para una cuenta sin contraseña unida a Google. Un ID
        token nuevo de la misma cuenta de Google, con el ``nonce`` del desafío vigente
        (``POST /v1/users/me/delete-challenge``), que se consume una sola vez. Si no
        sirve → **403**; sin verificador, sin claves de Google o sin Redis → **503**
        (``_confirm_with_google``).
    - Rate-limit: bucket propio por ``user_id`` (``check_account_delete_rate_limit``),
      chequeado ANTES de tocar la DB y bcrypt. Cuenta CADA intento, acertado o no: con un
      access robado frena el brute force de la contraseña. 429 con ``Retry-After``;
      fail-open si Redis cae.
    - 401 si el token falta / es inválido, **o** si el ``sub`` válido ya no tiene fila
      (identidad propia caduca, mismo criterio que ``/v1/auth/me``; nunca 404).
    - Mercado Pago (ADR-043): las suscripciones vivas (``pending``, ``authorized``,
      ``paused``) se dan de baja allá ANTES de borrar, aunque ``BILLING_ENABLED`` esté
      apagado: si no, la persona seguiría pagando. Si Mercado Pago falla, o hay una viva y
      no hay credenciales, **503** y no se borra nada (se puede reintentar).
    - Google Calendar (ADR-041 D6): si hay conexión, se revoca su token en Google antes de borrar
      (best-effort); la conexión y los eventos importados caen con el resto, por cascada.
    - Borrado: un ``DELETE`` Core sobre ``users`` (no ``session.delete``, que cargaría
      las relaciones ORM) + commit. Las FKs a ``users`` son ``ON DELETE CASCADE``: la
      base borra memoria (3 capas), sesiones, turnos, agenda, tareas, recordatorios,
      dispositivos, uso del modelo (``llm_usage_daily``), ``admin_audit`` y ``audit_log``
      (decisión de ``app/models/audit.py``: privacidad > compliance forense). No se
      escribe ``audit_log``: se borraría en la misma transacción.
    - Sesiones: tras el commit se revocan TODAS de inmediato con ``revoke_user`` (marca
      ``auth:revoked_user:<sub>`` en Redis, TTL = ``JWT_EXPIRE_MINUTES`` más
      ``USER_REVOCATION_MARGIN_SECONDS``: la vida máxima de un access, con margen para
      un refresh concurrente con el borrado, así que cuando la marca vence ya no queda
      ninguno emitido antes del borrado). ``get_current_claims`` y ``/v1/auth/refresh``
      la leen en el mismo ``MGET`` que la familia: cualquier access o refresh de la
      cuenta, en cualquier dispositivo, da 401 desde el request siguiente.
    - Sesión actual: además se revoca como en ``POST /v1/auth/logout`` (familia ``sid``
      + ``jti`` del access). Es redundante con la marca de usuario mientras ésta vive, y
      se mantiene a propósito: la familia dura lo que el refresh
      (``JWT_REFRESH_EXPIRE_MINUTES``), más que la marca, y son dos writes baratos.
    - Segunda barrera: si Redis está caído (fail-open) la marca no se escribe ni se lee;
      ahí un access ya emitido vive hasta su ``exp``, pero ``/v1/auth/refresh`` igual da
      401 porque el ``sub`` ya no tiene fila en ``users``.
    - Carrera conocida (con Redis sano): un request que ya pasó la auth ANTES del borrado
      y escribe DESPUÉS (un turno de chat, un evento) puede dar 500 por la FK a
      ``users``. La ventana dura lo que ese request en vuelo; el siguiente ya da 401.

    Regla #4: ni la contraseña ni el hash llegan a logs, respuestas o excepciones; el log
    del borrado lleva solo el ``user_id`` opaco.
    """
    settings = get_settings()
    if not await check_account_delete_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.account_delete_window_seconds)

    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()
    if body.password is not None:
        if user.password_hash is None or not await asyncio.to_thread(
            verify_password, body.password, user.password_hash
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail=_DELETE_FORBIDDEN_DETAIL
            )
    else:
        await _confirm_with_google(user, body.google_credential or "", verifier, store)

    # Mercado Pago (ADR-043): la baja va ANTES de borrar y NO es best-effort (un cobro que
    # sigue es peor que un borrado que hay que reintentar).
    try:
        await cancel_for_account_deletion(
            session,
            user_id=user_id,
            client=mercadopago_client,
            settings=settings,
            now=datetime.now(UTC),
        )
    except (BillingUnavailableError, MercadoPagoError) as exc:
        logger.warning("account delete: billing cancel failed: %s", type(exc).__name__)
        # Con código: la web distingue esta falla de la de Google (los dos son 503).
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "billing_cancel_failed",
                "message": "No se pudo dar de baja la suscripción; no se borró nada.",
            },
        ) from None

    # Google Calendar (ADR-041 D6): se revoca el token ANTES de borrar, porque después el
    # refresh token cifrado ya no existe. Best-effort: si Google no responde se sigue igual.
    try:
        await GoogleCalendarService(session, user_id, calendar_client).revoke_remote()
    except Exception as exc:
        logger.warning("account delete: google revoke failed: %s", type(exc).__name__)

    await session.execute(delete(User).where(User.id == user_id))
    await session.commit()

    # Todas las sesiones de la cuenta, en cualquier dispositivo (no hay índice sid -> user).
    await store.revoke_user(
        str(user_id),
        ttl_seconds=settings.jwt_expire_minutes * 60 + USER_REVOCATION_MARGIN_SECONDS,
    )
    sid = claims.get(SID_CLAIM)
    if sid is not None:
        await store.revoke_family(sid, ttl_seconds=refresh_ttl_seconds(settings))
    access_jti = claims.get("jti")
    if access_jti is not None:
        await store.revoke(access_jti, ttl_seconds=ttl_from_exp(claims))

    logger.info("account deleted: user=%s", user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/users/me/export", status_code=status.HTTP_200_OK)
async def export_account(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    embedder: EmbedderDep,
    reranker: RerankerDep,
) -> JSONResponse:
    """Exporta TODO lo que el backend guarda del usuario como un JSON descargable.

    - Contenido (``AccountExport``): perfil sin secretos, las 3 capas de memoria
      descifradas (el mismo ``MemoryExport`` de ``/v1/memory/export``), sesiones de chat,
      los turnos crudos que todavía no se purgaron (descifrados), agenda, tareas,
      recordatorios y dispositivos SIN el token de push.
    - Rate-limit: el MISMO bucket por ``user_id`` que ``GET /v1/memory/export``
      (``check_memory_export_rate_limit``), chequeado ANTES de tocar la DB. Las dos rutas
      descifran las mismas 3 capas: compartir la cuota evita que alternarlas duplique el
      techo del trabajo caro. fail-open si Redis cae; 429 con ``Retry-After``.
    - 401 si el token falta / es inválido, **o** si el ``sub`` válido ya no tiene fila
      (identidad propia caduca, mismo criterio que ``/v1/auth/me``; nunca 404).
    - Solo lectura: no escribe ``audit_log`` ni commitea (ver el service).

    Returns:
        ``JSONResponse`` con el ``AccountExport`` serializado, el header de descarga y
        ``Cache-Control: no-store`` (mismo criterio que ``/v1/memory/export``).
    """
    if not await check_memory_export_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().memory_export_window_seconds)
    service = AccountExportService(session, user_id, embedder=embedder, reranker=reranker)
    try:
        export = await service.export_all()
    except AccountNotFoundError as exc:
        raise _unauthorized() from exc
    return JSONResponse(
        content=export.model_dump(mode="json"),
        headers={
            "Content-Disposition": f'attachment; filename="{_ACCOUNT_EXPORT_FILENAME}"',
            "Cache-Control": "no-store",
        },
    )
