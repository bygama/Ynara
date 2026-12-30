"""Endpoints HTTP del módulo de auth: register, token, google, contraseña, sesiones y me.

JSON-only (sin OAuth2PasswordRequestForm / python-multipart): el front manda
``{email, password}`` como JSON. El trabajo de dominio (hashing, normalización,
verificación, anti-enumeración) vive en ``app/services/auth.py``; estos handlers
solo orquestan request -> service -> commit -> response wire.

Decisiones de seguridad (criticadas adversarialmente, NO re-litigar):

(a) Anti-enumeración en login. ``/auth/token`` devuelve EXACTAMENTE el mismo 401
    (status + ``detail`` + header ``WWW-Authenticate: Bearer``) tanto si el email
    no existe como si el password es incorrecto. NUNCA un 404. Sumado al
    timing-safe del service (dummy hash cuando el usuario no existe), no hay
    oráculo de enumeración por status, body ni timing en el login.

(b) Register 409 es un trade-off de enumeración CONSCIENTE. ``/auth/register``
    devuelve 409 ante un email ya registrado, lo que técnicamente revela que ese
    email existe. Se acepta a propósito en un despliegue mono-tenant (MVP):
    el alternativo (aceptar siempre y mandar un mail de "ya tenés cuenta") exige
    infra de mail que el MVP no tiene, y el valor de UX de un error claro de
    duplicado supera el riesgo de enumeración en este contexto. Con el registro abierto
    (el default) el único freno es el rate-limit por IP del register; si se prende el
    registro por invitación (``AUTH_INVITE_REQUIRED``), el código se valida antes del
    alta y sin un código usable no se llega al 409.

(c) Revocación con blocklist Redis (issue #63). ``/auth/logout`` blocklistea el
    ``jti`` del access (y del refresh si viene): ese token deja de servir aunque
    no haya expirado. ``/auth/refresh`` rota el refresh (single-use) y detecta
    reuse del viejo. El estado vive SOLO en Redis (sin tablas), con TTL =
    vida-restante del token (self-expire, sin GC). fail-OPEN: si Redis cae se
    pierde la revocación anticipada pero NO se rompe auth (se vuelve al baseline
    JWT-stateless: el token vale hasta su ``exp`` natural). Ver ENDPOINTS.md.
    Época de sesión (ADR-032 D5): los dos tokens llevan ``sep`` (copia de
    ``users.session_epoch``). ``/auth/refresh`` la compara contra la fila que ya lee
    (rama 0-ter) y ``get_current_claims`` contra una copia en Redis; subir la época corta
    todas las sesiones de la cuenta sin bloquearla.

(d) Rate-limit / lockout aplicativo (issue #63 + S4 P1 seguridad). ``/auth/token``
    limita por ``(ip, email_hash)``, ``/auth/register`` por ``ip`` y ``/auth/refresh``
    por ``(ip, sub)`` (ver ``app/core/ratelimit.py``). El 429 no da oráculo de
    enumeración. fail-OPEN si Redis cae (sin freno, baseline). El rate-limit
    aplicativo es una capa más; bcrypt (caro por intento) + WAF/reverse-proxy siguen
    siendo defensa de fondo.

(e) ``GET /auth/me`` es la PROPIA identidad, no un recurso ajeno. Si el ``sub`` del
    JWT (token válido) ya no tiene fila (user borrado, caso raro), se devuelve 401
    con ``WWW-Authenticate: Bearer`` —la identidad caducó, re-autenticarse— y NO un
    404: un 404 sugeriría un recurso ausente, no una identidad inválida. El
    aislamiento "ajena == inexistente → 404 sin oráculo" de ``/sessions/{id}`` /
    ``/memory`` aplica a recursos de OTROS users, no a la identidad del propio token.

(f) Ingreso con Google (ADR-032). ``/auth/google`` recibe el ID token de Google
    Identity Services, lo verifica (``app/core/google_id_token.py``), lo acepta una sola
    vez (``jti`` en Redis, falla cerrado) y entra, une o crea la cuenta
    (``sign_in_with_google``). Google solo prueba la identidad al entrar: la sesión es la
    de siempre, con los JWT de Ynara (regla #5).

Regla #4: ningún password ni hash llega a logs, respuestas ni excepciones. El
422 de Pydantic puede ecoar el ``input`` del campo que falló; en register el
campo que típicamente falla por longitud es ``password``, así que ese eco se
neutraliza con el handler de validación de ``app/core/validation_errors.py``, que no
devuelve el ``input`` en ningún 422. Ver el test ``test_no_leak_password_en_errores``.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import time
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError

from app.api.v1._google_confirm import (
    confirm_with_google,
    confirms_with_google,
    google_forbidden,
)
from app.api.v1._http import service_unavailable, too_many_requests
from app.api.v1._invites import admit_with_invite
from app.core.client_ip import parse_ip_networks as _trusted_networks
from app.core.client_ip import resolve_client_ip
from app.core.config import get_settings
from app.core.deps import (
    UNAUTHORIZED_DETAIL,
    CurrentClaims,
    CurrentUser,
    DbSession,
    GoogleVerifierDep,
    TokenStoreDep,
)
from app.core.google_id_token import (
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
    single_use_ttl,
)
from app.core.ratelimit import (
    PASSWORD_CHANGE_WINDOW_SECONDS,
    REVOKE_SESSIONS_WINDOW_SECONDS,
    check_google_rate_limit,
    check_login_rate_limit,
    check_password_change_rate_limit,
    check_password_forgot_rate_limit,
    check_password_reset_rate_limit,
    check_refresh_rate_limit,
    check_register_rate_limit,
    check_revoke_sessions_rate_limit,
    register_login_failure,
    reset_login_rate_limit,
)
from app.core.security import (
    AUTH_TIME_CLAIM,
    SEP_CLAIM,
    SID_CLAIM,
    InvalidTokenError,
    create_access_token,
    create_refresh_token,
    refresh_ttl_seconds,
    session_epoch_ttl_seconds,
    token_auth_time,
    token_epoch,
    ttl_from_exp,
    verify_token,
)
from app.core.token_store import TokenStore, TokenStoreUnavailableError
from app.models.user import User
from app.schemas.auth import (
    PASSWORD_INCLUDES_EMAIL_MESSAGE,
    GoogleSignInRequest,
    GoogleTokenOut,
    LoginRequest,
    LogoutRequest,
    PasswordChallengeOut,
    PasswordChangeRequest,
    PasswordForgotRequest,
    PasswordResetRequest,
    PasswordSetRequest,
    RefreshRequest,
    RegisterRequest,
    RevokeOtherSessionsRequest,
    TokenOut,
    password_includes_email,
)
from app.schemas.user import UserOut
from app.services.account_security import (
    PasswordIncludesEmailError,
    PasswordNotConfirmedError,
    StaleSessionError,
    change_password,
    revoke_other_sessions,
    set_first_password,
)
from app.services.auth import (
    EmailAlreadyRegisteredError,
    GoogleSignInConflictError,
    GoogleSignInRaceError,
    authenticate_user,
    heal_epoch_copy,
    normalize_email,
    register_user,
    sign_in_with_google,
)
from app.services.password_reset import reset_password
from app.workflows.password_reset_mail import enqueue_password_reset_mail

router = APIRouter()
logger = logging.getLogger(__name__)

# El mismo 400 para mail desconocido, código incorrecto, vencido o gastado (ADR-034 D4).
_RESET_INVALID_DETAIL = "codigo invalido o vencido"
# La contraseña actual mal, o una cuenta que no tiene. 403 y no 401: el front trata el 401
# como sesión vencida y cerraría la sesión.
_CURRENT_PASSWORD_DETAIL = "contrasena incorrecta"  # noqa: S105 (texto, no una credencial)
# El refresh que confirma la sesión no sirve. También 403: con un 401 el cliente renovaría la
# sesión, repetiría el pedido con el mismo refresh (ya gastado) y terminaría cerrándola.
_SESSION_NOT_CONFIRMED_DETAIL = "sesion no confirmada"

# Vida del desafío para crear la contraseña: lo que tarda la persona en elegir su cuenta en
# la ventana de Google (la misma que el del borrado).
PASSWORD_CHALLENGE_TTL_SECONDS = 300


def _client_ip(request: Request) -> str:
    """IP del cliente para el rate-limit. ``"unknown"`` si no hay client info.

    Resuelto config-driven y anti-spoof (issue #151): el peer inmediato es
    ``request.client.host``; solo si ese peer está en la allowlist
    ``settings.trusted_proxy_ips`` se lee la IP real del cliente del header
    ``settings.real_ip_header`` (default ``CF-Connecting-IP``). Default allowlist vacía =
    se usa el peer host (comportamiento legacy, cero riesgo). La lógica vive en la pura
    ``resolve_client_ip`` (testeable sin Request). Ver su docstring para las ramas.
    """
    peer = request.client.host if request.client else "unknown"
    settings = get_settings()
    return resolve_client_ip(
        peer,
        request.headers.get(settings.real_ip_header),
        trusted_networks=_trusted_networks(tuple(settings.trusted_proxy_ips)),
    )


# Textos del 409 del ingreso con Google (``detail.message``), por ``detail.code``.
_GOOGLE_CONFLICT_MESSAGES = {
    "google_link_requires_password": "Ya tenés una cuenta con este mail: entrá con tu contraseña.",
    "google_account_conflict": "Este mail ya está unido a otra cuenta de Google.",
}


def _session_tokens(user: User, *, auth_time: int | None = None) -> tuple[str, str]:
    """Access y refresh de una sesión nueva (``sid`` nuevo), con la época de la cuenta.

    ``auth_time`` es cuándo se entró: ahora en un login; lo que cambia los tokens de una sesión
    que ya estaba pasa el de esa sesión.
    """
    # Cada login nace una sesión nueva (sid uuid4) que va en AMBOS tokens: agrupa
    # el access + todos los refresh rotados bajo una única unidad de revocación
    # (familia). El logout-de-sesión y la reuse-detection del refresh la matan de
    # una (item 1 de #142). La época de sesión (ADR-032 D5) va en los dos tokens:
    # subirla los corta.
    claims = {
        SID_CLAIM: uuid4().hex,
        SEP_CLAIM: user.session_epoch or 0,
        AUTH_TIME_CLAIM: int(time.time()) if auth_time is None else auth_time,
    }
    return (
        create_access_token(str(user.id), claims),
        create_refresh_token(str(user.id), claims),
    )


def _unauthorized() -> HTTPException:
    """401 uniforme (mismo shape que ``get_current_user``). detail estático (regla #4).

    Reusa ``UNAUTHORIZED_DETAIL`` (en ``deps.py``) a propósito: el 401 de un token malo
    y el de credenciales de login deben ser indistinguibles (anti-enumeración).
    """
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


@router.post("/auth/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def register(
    body: RegisterRequest,
    session: DbSession,
    store: TokenStoreDep,
    request: Request,
) -> UserOut:
    """Registra un usuario nuevo. 201 con ``UserOut``; 409 si el email ya existe.

    El service crea + flushea (sin commit); este handler commitea al final
    (patrón ``chat.py``). Ante ``EmailAlreadyRegisteredError`` el service YA hizo
    ``rollback``, así que la sesión está limpia para responder el 409.

    Rate-limit por IP (issue #63): un freno laxo contra el registro masivo. Es la
    primera barrera, ANTES de tocar la DB. fail-open si Redis cae.

    Registro por invitación: con ``AUTH_INVITE_REQUIRED`` prendido exige un ``invite_code`` con
    cupo y lo descuenta en la misma transacción del alta (``admit_with_invite``). Sin un
    código usable responde 403 con ``detail = {code, message}``; ``code`` es
    ``invite_required``, ``invite_invalid``, ``invite_exhausted`` o ``invite_expired``.
    Apagado, el ``invite_code`` del body se ignora.

    Mapeo de errores: 429 rate-limit (por IP), 422 validación (Pydantic,
    automático), 403 código de invitación (si se exige), 409 email duplicado
    (trade-off de enumeración consciente, ver docstring del módulo), 201 éxito.
    """
    settings = get_settings()
    if not await check_register_rate_limit(store, ip=_client_ip(request)):
        raise too_many_requests(settings.auth_register_window_seconds)
    password_hash: str | None = None
    if settings.auth_invite_required:
        # Registro por invitación: valida y consume el código (ver ``_invites.admit_with_invite``).
        password_hash = await admit_with_invite(
            session, invite_code=body.invite_code, password=body.password
        )
    try:
        user = await register_user(
            session,
            email=body.email,
            password=body.password,
            display_name=body.display_name,
            password_hash=password_hash,
        )
    except EmailAlreadyRegisteredError as exc:
        # register_user YA hizo rollback: la sesión está usable. detail neutro,
        # sin password ni hash (regla #4).
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="email ya registrado",
        ) from exc
    await session.commit()
    return UserOut.model_validate(user)


@router.post("/auth/token", response_model=TokenOut, status_code=status.HTTP_200_OK)
async def token(
    body: LoginRequest,
    session: DbSession,
    store: TokenStoreDep,
    request: Request,
) -> TokenOut:
    """Verifica credenciales y devuelve access + refresh token. 200, 401 o 429.

    Anti-enumeración: el MISMO 401 (status + ``detail`` + ``WWW-Authenticate:
    Bearer``) para email inexistente y para password incorrecto; el service ya
    corre el dummy hash en el camino "usuario inexistente" para que el timing
    también sea uniforme. NUNCA un 404.

    Rate-limit / lockout (issue #63): el bucket es ``(ip, email_hash)``. Tras
    ``auth_login_max_attempts`` fallos en la ventana, el bucket queda en lockout y
    da 429 inmediato (sin tocar la DB ni bcrypt). El 429 NO es función de la
    existencia del email: ``register_login_failure`` se llama ante CUALQUIER
    ``user is None`` (incluido email inexistente, por el diseño anti-enum del
    service), así que el lockout llega al mismo número de intentos exista o no el
    email. No hay oráculo. fail-open si Redis cae (login sin freno, baseline
    pre-#63). Un login OK resetea el contador del bucket.

    Mapeo de errores: 429 lockout, 422 validación (Pydantic, automático), 401
    credenciales inválidas (uniforme), 200 éxito con access + refresh.
    """
    ip = _client_ip(request)
    if not await check_login_rate_limit(store, ip=ip, email=body.email):
        raise too_many_requests(get_settings().auth_login_lockout_seconds)
    user = await authenticate_user(session, email=body.email, password=body.password)
    if user is None:
        await register_login_failure(store, ip=ip, email=body.email)
        raise _unauthorized()
    await reset_login_rate_limit(store, ip=ip, email=body.email)
    access_token, refresh_token = _session_tokens(user)
    await heal_epoch_copy(session, store, user.id, epoch=user.session_epoch or 0)
    return TokenOut(access_token=access_token, refresh_token=refresh_token)


@router.post("/auth/google", response_model=GoogleTokenOut, status_code=status.HTTP_200_OK)
async def google(
    body: GoogleSignInRequest,
    session: DbSession,
    store: TokenStoreDep,
    verifier: GoogleVerifierDep,
    request: Request,
) -> GoogleTokenOut:
    """Entra con Google (ADR-032 D1 y D2): access + refresh + ``account_linked``.

    En este orden:

    1. Sin ``GOOGLE_CLIENT_ID`` el ingreso con Google está apagado: 404.
    2. Rate-limit por IP (bucket propio, ``AUTH_GOOGLE_*``): 429. fail-open.
    3. Verifica el ID token: 401 uniforme si no vale; 503 si no hay claves de Google con
       qué verificarlo.
    4. Lo acepta una sola vez: marca su ``jti`` en Redis hasta que deja de valer (``exp``
       más el margen de reloj). Ya usado: 401. Redis caído: 503 (falla cerrado).
    5. Entra, une o crea la cuenta (``sign_in_with_google``, que commitea):
       - 409 con ``detail = {code, message}`` si el mail es de otra cuenta que no se puede
         unir (``google_link_requires_password`` o ``google_account_conflict``);
       - 503 si al unir no se pudo cortar las sesiones (Redis) o si los choques de único
         no se resolvieron.

    Entra sin código de invitación aunque ``AUTH_INVITE_REQUIRED`` esté prendido.

    Regla #4: ni el token ni sus claims van a logs ni a respuestas de error.
    """
    if verifier is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
    settings = get_settings()
    if not await check_google_rate_limit(store, ip=_client_ip(request)):
        raise too_many_requests(settings.auth_google_window_seconds)
    try:
        identity = await verifier.verify(body.credential)
    except InvalidGoogleTokenError as exc:
        raise _unauthorized() from exc
    except GoogleKeysUnavailableError as exc:
        raise service_unavailable() from exc
    try:
        first_use = await store.claim_google_token(
            identity.jti, ttl_seconds=single_use_ttl(identity)
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    if not first_use:
        raise _unauthorized()
    try:
        result = await sign_in_with_google(
            session,
            store,
            identity,
            admin_ids=settings.admin_bootstrap_ids,
            epoch_ttl_seconds=session_epoch_ttl_seconds(settings),
        )
    except GoogleSignInConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": exc.code, "message": _GOOGLE_CONFLICT_MESSAGES[exc.code]},
        ) from exc
    except (TokenStoreUnavailableError, GoogleSignInRaceError) as exc:
        await session.rollback()
        raise service_unavailable() from exc
    access_token, refresh_token = _session_tokens(result.user)
    await heal_epoch_copy(session, store, result.user.id, epoch=result.user.session_epoch or 0)
    return GoogleTokenOut(
        access_token=access_token,
        refresh_token=refresh_token,
        account_linked=result.linked,
    )


@router.post("/auth/password/forgot", status_code=status.HTTP_202_ACCEPTED)
async def password_forgot(
    body: PasswordForgotRequest,
    store: TokenStoreDep,
    request: Request,
) -> Response:
    """Pide el código para recuperar la contraseña (ADR-034 D2). 202, sin body.

    En este orden:

    1. ``MAIL_BACKEND=off``: 503. No dice nada de la cuenta.
    2. Rate-limit por el hash del mail y por IP (``AUTH_PASSWORD_FORGOT_*``): 429. Cuenta
       exista o no la cuenta. fail-open.
    3. Encola la task que busca la cuenta y manda el mail. La request no busca la cuenta:
       la respuesta es la misma y tarda lo mismo haya o no una. Si el broker no responde,
       503.

    Regla #4: el mail no va a logs ni a los eventos de Celery (se encola con un ``argsrepr``
    fijo que no lo muestra).
    """
    settings = get_settings()
    if settings.mail_backend == "off":
        raise service_unavailable()
    ip = _client_ip(request)
    if not await check_password_forgot_rate_limit(store, ip=ip, email=body.email):
        raise too_many_requests(settings.auth_password_forgot_window_seconds)
    try:
        # ``apply_async`` publica al broker de forma sincrónica: fuera del event loop.
        await asyncio.to_thread(enqueue_password_reset_mail, normalize_email(body.email))
    except Exception as exc:
        logger.error("password_forgot: no se pudo encolar: %s", type(exc).__name__)
        raise service_unavailable() from None
    return Response(status_code=status.HTTP_202_ACCEPTED)


@router.post("/auth/password/reset", status_code=status.HTTP_204_NO_CONTENT)
async def password_reset(
    body: PasswordResetRequest,
    session: DbSession,
    store: TokenStoreDep,
    request: Request,
) -> Response:
    """Restablece la contraseña con el código que llegó por mail (ADR-034 D4). 204.

    En este orden:

    1. Pydantic valida el body y la contraseña nueva con las reglas del register: 422, que
       no cuenta en el rate-limit.
    2. Rate-limit por IP y mail, y por IP (``AUTH_PASSWORD_RESET_*``): 429. Cuenta exista o
       no la cuenta. fail-open.
    3. ``reset_password``: consume el código, guarda la contraseña y corta todas las
       sesiones. Mail desconocido, cuenta sin contraseña o de un admin, código incorrecto,
       vencido o ya usado: el mismo 400. Redis caído: 503 (falla cerrado), exista o no la
       cuenta.
    4. Limpia el bloqueo del login de ese mail desde esta IP.

    Después se entra con el login normal: este endpoint no devuelve tokens.

    Regla #4: ni el mail, ni el código, ni la contraseña van a logs ni a errores.
    """
    settings = get_settings()
    ip = _client_ip(request)
    if not await check_password_reset_rate_limit(store, ip=ip, email=body.email):
        raise too_many_requests(settings.auth_password_reset_window_seconds)
    try:
        user_id = await reset_password(
            session,
            store,
            email=body.email,
            code=body.code,
            new_password=body.new_password,
            admin_ids=settings.admin_bootstrap_ids,
            epoch_ttl_seconds=session_epoch_ttl_seconds(settings),
        )
    except TokenStoreUnavailableError as exc:
        await session.rollback()
        raise service_unavailable() from exc
    if user_id is None:
        await session.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_RESET_INVALID_DETAIL)
    await reset_login_rate_limit(store, ip=ip, email=body.email)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _password_includes_email() -> RequestValidationError:
    """El 422 de siempre (con ``loc``) para lo que Pydantic no puede mirar sin la cuenta."""
    return RequestValidationError(
        [
            {
                "type": "value_error",
                "loc": ("body", "new_password"),
                "msg": f"Value error, {PASSWORD_INCLUDES_EMAIL_MESSAGE}",
            }
        ]
    )


async def _limit_password_attempts(
    store: TokenStore, user_id: UUID, claims: dict[str, Any]
) -> None:
    """429 si ya probó demasiadas veces; 503 si no hay Redis para contarlo."""
    try:
        allowed = await check_password_change_rate_limit(
            store, user_id=str(user_id), sid=claims.get(SID_CLAIM)
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    if not allowed:
        raise too_many_requests(PASSWORD_CHANGE_WINDOW_SECONDS)


@router.post("/auth/password/change", response_model=TokenOut, status_code=status.HTTP_200_OK)
async def password_change(
    body: PasswordChangeRequest,
    session: DbSession,
    user_id: CurrentUser,
    claims: CurrentClaims,
    store: TokenStoreDep,
) -> TokenOut:
    """Cambia la contraseña con la sesión iniciada. 200 con tokens nuevos.

    Cierra **todas** las sesiones y da de baja los dispositivos con avisos. La que lo pide
    sigue con los tokens de la respuesta: los que tenía dejan de valer.

    En este orden:

    1. Pydantic valida la contraseña nueva con las reglas del register: 422, que no cuenta
       en el rate-limit.
    2. Rate-limit por sesión y por usuario, compartido con ``/auth/password/set``: 429.
       Cuenta cada intento, acertado o no. Falla cerrado: sin Redis, 503 antes de mirar la
       contraseña (la respuesta no puede decir si estaba bien).
    3. ``change_password``: 401 si otra sesión ya cortó a esta; el mismo 403 si la actual no
       coincide o la cuenta no tiene contraseña; 422 si la nueva incluye el mail; 503 si no
       se pudieron cortar las sesiones (Redis), y ahí la contraseña no cambia.

    Regla #4: ninguna de las dos contraseñas va a logs ni a respuestas.
    """
    await _limit_password_attempts(store, user_id, claims)
    try:
        user = await change_password(
            session,
            store,
            user_id=user_id,
            epoch=token_epoch(claims),
            current_password=body.current_password,
            new_password=body.new_password,
            epoch_ttl_seconds=session_epoch_ttl_seconds(get_settings()),
        )
    except StaleSessionError as exc:
        raise _unauthorized() from exc
    except PasswordNotConfirmedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=_CURRENT_PASSWORD_DETAIL
        ) from exc
    except PasswordIncludesEmailError as exc:
        raise _password_includes_email() from exc
    except TokenStoreUnavailableError as exc:
        await session.rollback()
        raise service_unavailable() from exc
    access_token, refresh_token = _session_tokens(user, auth_time=token_auth_time(claims) or 0)
    return TokenOut(access_token=access_token, refresh_token=refresh_token)


@router.post(
    "/auth/password/set/challenge",
    response_model=PasswordChallengeOut,
    status_code=status.HTTP_200_OK,
)
async def password_set_challenge(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    verifier: GoogleVerifierDep,
) -> PasswordChallengeOut:
    """Pide el desafío para crear la contraseña de una cuenta de Google. 200 ``{nonce}``.

    Como ``POST /v1/users/me/delete-challenge``, con su propia key: un token pedido para
    crear la contraseña no sirve para borrar la cuenta, ni al revés. 403 si la cuenta ya
    tiene contraseña o no está unida a Google; 503 sin ``GOOGLE_CLIENT_ID`` o sin Redis.
    """
    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()
    if not confirms_with_google(user):
        raise google_forbidden()
    if verifier is None:
        raise service_unavailable()
    nonce = secrets.token_urlsafe(32)
    try:
        await store.put_password_challenge(
            str(user_id), nonce, ttl_seconds=PASSWORD_CHALLENGE_TTL_SECONDS
        )
    except TokenStoreUnavailableError as exc:
        raise service_unavailable() from exc
    return PasswordChallengeOut(nonce=nonce)


@router.post("/auth/password/set", response_model=TokenOut, status_code=status.HTTP_200_OK)
async def password_set(
    body: PasswordSetRequest,
    session: DbSession,
    user_id: CurrentUser,
    claims: CurrentClaims,
    store: TokenStoreDep,
    verifier: GoogleVerifierDep,
) -> TokenOut:
    """Crea la contraseña de una cuenta que entra con Google. 200 con tokens nuevos.

    ADR-032 D4 pide la sesión iniciada; acá además se confirma con un ID token nuevo de
    Google (la prueba de identidad de D6). Sin eso, un access robado alcanzaría para ponerle
    una contraseña a la cuenta y quedarse con ella.

    Mismo rate-limit, mismos errores y mismo corte de sesiones que ``/auth/password/change``,
    más el 403 si la confirmación no sirve o la cuenta ya tiene contraseña, y el 503 sin
    verificador o sin las claves de Google. La cuenta sigue unida a Google.
    """
    await _limit_password_attempts(store, user_id, claims)
    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()
    # Antes de la confirmación: el token de Google es de un solo uso, y una contraseña que
    # no sirve no tiene que gastarlo.
    if user.email and password_includes_email(body.new_password, user.email):
        raise _password_includes_email()
    await confirm_with_google(
        user,
        body.google_credential,
        verifier,
        store,
        consume_challenge=store.consume_password_challenge,
    )
    try:
        user = await set_first_password(
            session,
            store,
            user_id=user_id,
            epoch=token_epoch(claims),
            google_sub=user.google_sub or "",
            new_password=body.new_password,
            epoch_ttl_seconds=session_epoch_ttl_seconds(get_settings()),
        )
    except StaleSessionError as exc:
        raise _unauthorized() from exc
    except PasswordNotConfirmedError as exc:
        raise google_forbidden() from exc
    except PasswordIncludesEmailError as exc:
        raise _password_includes_email() from exc
    except TokenStoreUnavailableError as exc:
        await session.rollback()
        raise service_unavailable() from exc
    access_token, refresh_token = _session_tokens(user, auth_time=token_auth_time(claims) or 0)
    return TokenOut(access_token=access_token, refresh_token=refresh_token)


async def _is_live_refresh_of(
    claims: dict[str, Any], refresh_token: str, store: TokenStore
) -> bool:
    """¿``refresh_token`` es el refresh vigente de la sesión del access (``claims``)?

    Los chequeos de ``/auth/refresh``. La familia y la cuenta revocadas ya las miró el access,
    que tiene el mismo ``sid`` y ``sub``, y la época se compara contra la fila más adelante. No
    lo consume: si el corte falla, la sesión tiene que poder seguir.
    """
    try:
        payload = verify_token(refresh_token, expected_type="refresh")
    except InvalidTokenError:
        return False
    jti, sid = payload.get("jti"), payload.get(SID_CLAIM)
    return (
        jti is not None
        and sid is not None
        and sid == claims.get(SID_CLAIM)
        and payload.get("sub") == claims.get("sub")
        and token_epoch(payload) == token_epoch(claims)
        and not await store.is_revoked(jti)
    )


@router.post(
    "/auth/sessions/revoke-others", response_model=TokenOut, status_code=status.HTTP_200_OK
)
async def sessions_revoke_others(
    body: RevokeOtherSessionsRequest,
    session: DbSession,
    user_id: CurrentUser,
    claims: CurrentClaims,
    store: TokenStoreDep,
) -> TokenOut:
    """Cierra la sesión en los otros dispositivos. 200 con tokens nuevos para esta.

    Sube la época de sesión, que corta todas: esta sigue con los tokens de la respuesta.
    También da de baja los dispositivos con avisos.

    Pide el refresh vigente de esta sesión: con un access robado solo, quien lo tiene se
    quedaría con una sesión renovable y echaría a la dueña. Si no sirve, 403. Se mira antes de
    contar el intento, así el access robado tampoco le gasta el cupo.

    Rate-limit por sesión y por usuario, en su propio bucket: 429. 401 si otra sesión ya cortó
    a esta; 503 sin Redis, y ahí no se cerró nada.
    """
    if not await _is_live_refresh_of(claims, body.refresh_token, store):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail=_SESSION_NOT_CONFIRMED_DETAIL
        )
    try:
        if not await check_revoke_sessions_rate_limit(
            store, user_id=str(user_id), sid=claims.get(SID_CLAIM)
        ):
            raise too_many_requests(REVOKE_SESSIONS_WINDOW_SECONDS)
        user = await revoke_other_sessions(
            session,
            store,
            user_id=user_id,
            epoch=token_epoch(claims),
            epoch_ttl_seconds=session_epoch_ttl_seconds(get_settings()),
        )
    except StaleSessionError as exc:
        raise _unauthorized() from exc
    except TokenStoreUnavailableError as exc:
        await session.rollback()
        raise service_unavailable() from exc
    access_token, refresh_token = _session_tokens(user, auth_time=token_auth_time(claims) or 0)
    return TokenOut(access_token=access_token, refresh_token=refresh_token)


@router.post("/auth/refresh", response_model=TokenOut, status_code=status.HTTP_200_OK)
async def refresh(
    body: RefreshRequest, session: DbSession, store: TokenStoreDep, request: Request
) -> TokenOut:
    """Rota un refresh token: devuelve access + refresh nuevos. 200, 401 o 429.

    El refresh es **single-use** con **reuse-detection a nivel familia (sid)**,
    retry-safe (item 1 de #142). Ramas:

    0. **familia o usuario revocados:** si el ``sid`` del refresh ya fue revocado
       (logout-de-sesión o un breach previo) o su ``sub`` tiene la marca de
       ``revoke_user`` (cuenta borrada con ``DELETE /v1/users/me``), NO rota -> 401.
       Ambas marcas salen de un solo ``MGET`` (``auth_status`` con ``jti=None``).
       ``/refresh`` no pasa por ``get_current_claims``, así que este chequeo es
       explícito (de lo contrario un logout no mataría el refresh que no se mandó en
       el body).

    0-bis. **identidad caduca:** si el ``sub`` ya no tiene fila en ``users`` (cuenta
       borrada), NO rota -> el mismo 401 uniforme. Es la segunda barrera para cuando
       Redis está caído (fail-open: la marca de la rama 0 no se escribió o no se pudo
       leer). Es una lectura por PK, ANTES del gate atómico: el ``jti`` viejo no se
       consume (no hay ``revoke_if_absent``), igual que en la rama 0. Sin esto, cada
       rotación traía un ``exp`` nuevo y las sesiones de una cuenta borrada se
       renovaban sin fin. Un ``sub`` que no es un UUID cae al mismo 401.

    0-ter. **sesión cortada (ADR-032 D5):** si el ``sep`` del refresh no es la
       ``session_epoch`` de la fila que leyó la 0-bis, NO rota -> 401. Compara contra la
       base, así que corta aunque Redis esté caído; también va ANTES del gate atómico.
       Las ramas 1 y 2 emiten con la época de la fila.

    1. **first-use (camino feliz):** el gate atómico ``revoke_if_absent`` (SET NX
       EX, cierra el TOCTOU de rotaciones concurrentes) blocklistea el ``jti`` viejo
       SOLO si no estaba ya revocado. Si gana el claim, mintea un par nuevo
       propagando el ``sid`` (familia) y deja un **grace marker** corto apuntando al
       sucesor (para que un retry de red benigno sea idempotente).

    2. **benign-retry (dentro del grace):** si NO ganó el claim (ya estaba revocado)
       PERO existe el grace marker, es un reenvío del MISMO refresh dentro de la
       ventana (timeout TCP móvil + retry). NO se revoca la familia: se re-mintea un
       par usable de la misma familia. El ``jti`` viejo sigue muerto (no se
       des-revoca); como toda la familia se mata de una vía ``sid``, re-mintear no
       agranda el blast-radius.

    3. **breach (reuse fuera del grace):** si NO ganó el claim y NO hay grace marker,
       un refresh ya rotado resurgió tarde -> replay/robo. Se revoca la familia
       ENTERA (mata el refresh + todos los access hermanos vía ``get_current_claims``)
       y se da 401.

    Compat: un refresh sin ``sid`` (pre-item 1) cae a la rama 1 arrancando una
    familia nueva; reusarlo cae a la rama 3 SIN family-revoke (no hay sid que matar)
    -> degrada al single-use de #142 sin nukear nada imposible.

    Rate-limit (S4, P1 seguridad): bucket por ``(ip, sub)``. Tras validar firma +
    ``sub`` (un token basura ya dio 401 antes), si se cruza el techo de la ventana ->
    429 con ``Retry-After`` (mismo shape que el login). El refresh es rotación
    legítima frecuente, así que el techo es MÁS permisivo que el del login. fail-open
    si Redis cae (rota sin freno, baseline).

    fail-open: ``revoke_if_absent`` True si Redis cae (rota igual);
    ``get_grace_marker`` None si Redis cae (un retry cae a rama 3 pero
    ``revoke_family`` también es no-op -> 401 sin revocación persistente).

    Regla #4: 401 uniforme; ni PyJWT, ni el token, ni el ``jti``/``sid`` se loguean
    ni se devuelven (``verify_token`` deja el detalle de PyJWT solo en ``__cause__``).
    """
    try:
        payload = verify_token(body.refresh_token, expected_type="refresh")
    except InvalidTokenError as exc:
        raise _unauthorized() from exc
    old_jti = payload.get("jti")
    sub = payload.get("sub")
    if old_jti is None or sub is None:
        # Un refresh sin jti/sub no es rotable: los refresh siempre nacen con
        # ambos, así que su ausencia es sospechosa -> 401 uniforme.
        raise _unauthorized()
    sid = payload.get(SID_CLAIM)
    settings = get_settings()

    # Rate-limit por (ip, sub) (S4, P1 seguridad): el endpoint era público sin
    # freno. Va DESPUÉS de validar la firma + sub (un token basura ya dio 401, no
    # entra acá) y ANTES de tocar Redis para rotar: un sub identificado que abusa
    # del refresh se frena temprano. fail-open si Redis cae (rota sin freno,
    # baseline). El 429 usa el mismo shape que el login (Retry-After con la ventana
    # del refresh). No introduce oráculo: el 401 de firma mala ya ocurrió antes.
    if not await check_refresh_rate_limit(store, ip=_client_ip(request), sub=sub):
        raise too_many_requests(settings.auth_refresh_window_seconds)

    # --- RAMA 0: familia o usuario ya revocados (logout, breach o cuenta borrada) ---
    # /refresh NO pasa por get_current_claims, así que el family-check del access
    # no lo cubre: lo hacemos explícito acá. Un refresh cuya familia murió NO rota
    # (si no, un logout no mataría el refresh que no fue al body), y tampoco uno cuyo
    # sub fue revocado por DELETE /v1/users/me. Las dos marcas van en el MISMO MGET
    # (auth_status); el jti va como None a propósito: su blocklist es el gate de las
    # ramas 1-3 y leerlo acá cambiaría la reuse-detection. Se chequea ANTES del gate
    # atómico para que una familia muerta jamás re-mintee. fail-open: si Redis cae,
    # auth_status devuelve todo False -> se cae al baseline (la rama 0-bis igual frena
    # a una cuenta borrada).
    _, family_revoked, user_revoked = await store.auth_status(None, sid, str(sub))
    if family_revoked or user_revoked:
        raise _unauthorized()

    # --- RAMA 0-bis: identidad caduca (cuenta borrada desde otra sesión) ---
    # /refresh no lee la DB en ningún otro punto: sin esta lectura por PK, una sesión
    # de una cuenta borrada rotaría para siempre. Va ANTES del gate atómico para no
    # consumir el jti viejo (mismo criterio que la rama 0). 401 uniforme, sin oráculo:
    # el que llega acá ya presentó un refresh firmado para ese sub.
    try:
        user_id = UUID(str(sub))
    except ValueError as exc:
        raise _unauthorized() from exc
    user = await session.get(User, user_id)
    if user is None:
        raise _unauthorized()
    # --- RAMA 0-ter: sesión cortada (ADR-032 D5) ---
    # Si la época del refresh no es la de la fila, la cuenta se unió con Google o se le
    # restableció la contraseña después de emitirlo: no rota. Compara contra la base (no
    # contra la copia en Redis), así que corta aunque Redis esté caído. Va antes del gate
    # atómico, igual que las ramas 0 y 0-bis.
    # ``or 0``: un ``User`` sin persistir (tests con la fila en un mock) no tiene el default
    # de la columna aplicado; en la base es NOT NULL DEFAULT 0.
    epoch = user.session_epoch or 0
    if token_epoch(payload) != epoch:
        raise _unauthorized()
    # El refresh vale contra la fila, pero con la copia por delante el access nuevo daría 401.
    await heal_epoch_copy(session, store, user_id, epoch=epoch)

    # Rotar no es volver a entrar: el par nuevo lleva la hora del login que trae el viejo.
    auth_time = token_auth_time(payload) or 0

    # --- RAMA 1: first-use (gate atómico gana el claim) ---
    if await store.revoke_if_absent(old_jti, ttl_seconds=ttl_from_exp(payload)):
        new_refresh_jti = uuid4().hex
        # Grace marker ANTES de responder, apuntando al sucesor: habilita el
        # retry-safe (rama 2). Solo tiene sentido con sid (sin familia no hay
        # retry-safe que ofrecer).
        if sid is not None:
            await store.set_grace_marker(
                old_jti,
                new_refresh_jti,
                ttl_seconds=settings.auth_refresh_reuse_grace_seconds,
            )
        # Propaga el sid; si faltaba (token pre-item 1), arranca una familia nueva.
        new_sid = sid if sid is not None else uuid4().hex
        new_claims = {SID_CLAIM: new_sid, SEP_CLAIM: epoch, AUTH_TIME_CLAIM: auth_time}
        return TokenOut(
            access_token=create_access_token(sub, new_claims),
            refresh_token=create_refresh_token(sub, new_claims, jti=new_refresh_jti),
        )

    # Llegamos acá: revoke_if_absent devolvió False => old_jti YA estaba revocado.
    # --- RAMA 2: benign-retry idempotente (dentro del grace) ---
    successor_jti = await store.get_grace_marker(old_jti) if sid is not None else None
    if successor_jti is not None:
        # Retry de red: el cliente reenvió el mismo refresh dentro de la ventana.
        # Idempotencia REAL: el refresh re-emitido reusa el jti del sucesor canónico
        # (el que minteó la rama 1), así TODOS los retries de ``old_jti`` convergen
        # en UNA sola cadena en vez de forkear la familia en ramas paralelas que
        # evadirían la reuse-detection hasta el exp natural (30d). El ``jti`` viejo
        # sigue blocklisteado (no se des-revoca); un reuse posterior del sucesor
        # fuera de SU propio grace vuelve a caer en la rama 3 (breach) y la familia
        # se revoca. El access es nuevo (independiente, vida corta propia).
        retry_claims = {SID_CLAIM: sid, SEP_CLAIM: epoch, AUTH_TIME_CLAIM: auth_time}
        return TokenOut(
            access_token=create_access_token(sub, retry_claims),
            refresh_token=create_refresh_token(sub, retry_claims, jti=successor_jti),
        )

    # --- RAMA 3: breach (reuse fuera del grace) ---
    if sid is not None:
        await store.revoke_family(sid, ttl_seconds=refresh_ttl_seconds(settings))
    raise _unauthorized()


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    body: LogoutRequest,
    store: TokenStoreDep,
    claims: CurrentClaims,
) -> Response:
    """Revoca la sesión actual (familia entera) + el refresh del body. 204 No Content.

    Si el access trae ``sid`` (item 1 de #142), revoca la FAMILIA entera de esa
    sesión: el refresh, el access actual y cualquier access hermano dejan de servir
    (vía ``get_current_claims`` -> ``auth_status`` -> family_revoked). Otras sesiones
    (otro device, otro login con distinto ``sid``) quedan intactas: blast-radius
    mínimo. La family-revocation usa el TTL completo del refresh (la familia
    sobrevive a cualquier jti).

    Se mantienen ADEMÁS los ``revoke`` por ``jti`` individuales (access del header +
    refresh del body): para un token pre-item 1 SIN ``sid`` no hay familia que matar,
    así que el revoke por jti sigue siendo su única defensa. Con ``sid`` presente son
    redundantes (la familia ya los cubre) pero inofensivos y baratos -> compat sin
    ramas extra.

    Un refresh inválido en el body se IGNORA en silencio: logout es idempotente y
    best-effort, un token basura no debe dar error.

    Regla #4: no se loguea ni se devuelve ningún token/jti/sid crudo. fail-open: si
    Redis cae al escribir, el logout "falla en silencio" (el store es best-effort)
    pero el token expira solo.
    """
    sid = claims.get("sid")
    if sid is not None:
        await store.revoke_family(sid, ttl_seconds=refresh_ttl_seconds(get_settings()))
    access_jti = claims.get("jti")
    if access_jti is not None:
        await store.revoke(access_jti, ttl_seconds=ttl_from_exp(claims))
    if body.refresh_token is not None:
        try:
            refresh_payload = verify_token(body.refresh_token, expected_type="refresh")
        except InvalidTokenError:
            refresh_payload = None  # best-effort: refresh basura no rompe el logout.
        if refresh_payload is not None and refresh_payload.get("jti") is not None:
            await store.revoke(refresh_payload["jti"], ttl_seconds=ttl_from_exp(refresh_payload))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/auth/me", response_model=UserOut, status_code=status.HTTP_200_OK)
async def me(session: DbSession, user_id: CurrentUser) -> UserOut:
    """Devuelve el ``UserOut`` de la identidad autenticada. 200 o 401.

    El ``user_id`` sale del JWT (``CurrentUser``, ya validado por
    ``get_current_user``: 401 si el token falta / es invalido / expiro). Se busca
    el ``User`` por ese id (``session.get``).

    401, NO 404, si el user no existe. Es la PROPIA identidad, no un lookup de
    recurso ajeno: un token valido cuyo ``sub`` ya no tiene fila (user borrado,
    caso raro) representa una identidad que dejo de existir, asi que la respuesta
    correcta es 401 con ``WWW-Authenticate: Bearer`` (re-autenticarse), igual que
    un token invalido. Un 404 sugeriria erroneamente un recurso ausente y no la
    identidad caduca; ademas el aislamiento de ``/sessions/{id}`` (404 sin oraculo)
    aplica a recursos AJENOS, no a la identidad propia.

    Regla #4: ``UserOut`` nunca expone ``password_hash`` (no es campo del schema),
    asi que la respuesta no filtra credenciales.

    Returns:
        ``UserOut`` del usuario autenticado (sin nada sensible).
    """
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=UNAUTHORIZED_DETAIL,
            headers={"WWW-Authenticate": "Bearer"},
        )
    return UserOut.model_validate(user)
