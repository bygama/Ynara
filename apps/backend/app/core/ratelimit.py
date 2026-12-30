"""Rate-limit / lockout aplicativo del login y register (issue #63).

Estrategia: contador con ventana fija (fixed-window por TTL) sobre el bucket
``(ip, email_hash)`` para el login, y por ``ip`` para el register, más un
lockout explícito que se activa al cruzar el threshold.

Funciones puras que reciben el ``store`` (``TokenStore``): testeables con el
``InMemoryTokenStore`` sin Redis. El estado vive SOLO en Redis en prod (sin
tablas, sin alembic).

Decisiones de seguridad (NO re-litigar):

- **Anti-enumeración:** la key del login es ``ip:email_hash``, NO ``email_hash``
  solo. Un lockout de un bucket le dice al atacante "probaste mucho ESTE par
  (ip,email)" — cierto exista o no el email —, no "este email existe". Además el
  endpoint llama ``register_login_failure`` ante CUALQUIER ``user is None``
  (email inexistente incluido, por el diseño anti-enum del service), así que el
  contador sube igual y el 429 llega al MISMO número de intentos exista o no el
  email. No hay oráculo de existencia.

- **PII fuera de la infra (regla #4):** la key usa ``sha256(email)[:32]``, NUNCA
  el email crudo. Una key de Redis con el email sería un leak de PII en la infra.
  Se normaliza con la MISMA normalización que el login (trim + lower) para que
  ``A@X.com`` y ``a@x.com`` colapsen al mismo bucket.

- **fail-OPEN:** todo el cálculo se apoya en ``store`` que ya degrada seguro si
  Redis cae (``incr_with_ttl`` => 0, ``has_flag`` => False). ``check_*`` devuelve
  ``True`` (permitir) y ``register_*`` no rompe. Volvemos al baseline pre-#63
  (login sin freno) en vez de auto-DoSearnos.

Resolución de IP real (issue #151): ``ip`` ya NO es el ``request.client.host``
crudo. ``resolve_client_ip`` lee la IP real del header ``REAL_IP_HEADER`` (p.ej.
``CF-Connecting-IP``) SOLO cuando el peer inmediato está en la allowlist
``trusted_proxy_ips`` (IPs/CIDRs de proxies confiables); si el peer no es de
confianza se usa el peer host (sin tocar el header, anti-spoof). Default: la
allowlist vacía => siempre el peer host (cero riesgo), igual que antes de #151.
"""

from __future__ import annotations

import hashlib

from app.core.config import get_settings
from app.core.token_store import TokenStore, TokenStoreUnavailableError

# Prefijos de keys. El email va hasheado (regla #4), nunca crudo.
_LOGIN_COUNTER_PREFIX = "auth:ratelimit:login:"
_LOGIN_LOCKOUT_PREFIX = "auth:lockout:login:"
_REGISTER_COUNTER_PREFIX = "auth:ratelimit:register:"
# Ingreso con Google (ADR-032 D1), por IP. Bucket propio: cada ingreso con Google pasa por
# acá, no solo el alta, así que no comparte el techo del register.
_GOOGLE_COUNTER_PREFIX = "auth:ratelimit:google:"
# Restablecer la contraseña con el código (ADR-034 D4): un bucket por el hash del mail y
# otro por IP. S105: son prefijos de key, no credenciales.
_PASSWORD_RESET_EMAIL_PREFIX = "auth:ratelimit:password_reset:email:"  # noqa: S105
_PASSWORD_RESET_IP_PREFIX = "auth:ratelimit:password_reset:ip:"  # noqa: S105
_PASSWORD_FORGOT_EMAIL_PREFIX = "auth:ratelimit:password_forgot:email:"  # noqa: S105
_PASSWORD_FORGOT_IP_PREFIX = "auth:ratelimit:password_forgot:ip:"  # noqa: S105
# Buckets de los rate-limits agregados en S4 (P1 seguridad). El refresh va por
# (ip, sub); chat, export y wipe por user_id. El ``sub``/``user_id`` NO se hashea: a
# diferencia del email NO es PII directa (es un UUID opaco, no un identificador
# personal como el mail), así que va crudo en la key — documentado a propósito.
# La IP del refresh tampoco se hashea (es el mismo criterio que login/register).
_REFRESH_COUNTER_PREFIX = "auth:ratelimit:refresh:"
_CHAT_COUNTER_PREFIX = "chat:ratelimit:turn:"
_MEMORY_EXPORT_COUNTER_PREFIX = "memory:ratelimit:export:"
_MEMORY_WIPE_COUNTER_PREFIX = "memory:ratelimit:wipe:"
_MEMORY_SEARCH_COUNTER_PREFIX = "memory:ratelimit:search:"
# Bucket de DELETE /v1/users/me (borrado de cuenta), por user_id. Prefijo propio: no
# comparte cuota con el wipe de memoria (son dos operaciones distintas).
_ACCOUNT_DELETE_COUNTER_PREFIX = "users:ratelimit:delete:"
# Bucket de /v1/sessions (issue #208), por user_id. UN solo prefijo compartido por
# las 3 rutas (list/get/close): un techo unico por usuario es el minimo viable que
# cierra el gap de abuso (las 3 son ops baratas: 2 SELECTs el list, 1 get el detail,
# 1 get + commit idempotente el close). El ``:read:`` reserva el segmento por si en
# el futuro se splitea close en su propio bucket (basta agregar otra key/settings).
_SESSIONS_COUNTER_PREFIX = "sessions:ratelimit:read:"
# Bucket de /v1/events (dominio Agenda, ADR-023), por user_id. UN solo prefijo
# compartido por las 4 rutas (list/create/patch/delete): un techo único por usuario
# es el mínimo viable que cierra el gap de abuso del CRUD de agenda. Mismo criterio
# que el bucket de sessions.
_EVENTS_COUNTER_PREFIX = "events:ratelimit:crud:"
_GCAL_SYNC_COUNTER_PREFIX = "integrations:ratelimit:gcal-sync:"
_GCAL_LINK_COUNTER_PREFIX = "integrations:ratelimit:gcal-link:"
# Bucket de /v1/tasks (dominio TAREAS, Fase D1), por user_id. UN solo prefijo
# compartido por list/patch/delete: un techo único por usuario cierra el gap
# de abuso del CRUD de tareas. Mismo criterio que el bucket de events.
_TASKS_COUNTER_PREFIX = "tasks:ratelimit:crud:"
# Bucket de /v1/reminders (dominio Recordatorios), por user_id. UN solo prefijo
# compartido por las 4 rutas (list/create/patch/delete): un techo único por usuario
# cierra el gap de abuso del CRUD de recordatorios. Mismo criterio que events/tasks.
_REMINDERS_COUNTER_PREFIX = "reminders:ratelimit:crud:"


def _normalize_email(email: str) -> str:
    """Trim + lower. IDÉNTICA a la del service (consistencia de bucket con el login)."""
    return email.strip().lower()


def _email_hash(email: str) -> str:
    """sha256 del email normalizado, truncado a 32 hex. NUNCA el email crudo (regla #4)."""
    normalized = _normalize_email(email)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:32]


def _login_counter_key(ip: str, email: str) -> str:
    return f"{_LOGIN_COUNTER_PREFIX}{ip}:{_email_hash(email)}"


def _login_lockout_key(ip: str, email: str) -> str:
    return f"{_LOGIN_LOCKOUT_PREFIX}{ip}:{_email_hash(email)}"


def _register_counter_key(ip: str) -> str:
    return f"{_REGISTER_COUNTER_PREFIX}{ip}"


def _google_counter_key(ip: str) -> str:
    return f"{_GOOGLE_COUNTER_PREFIX}{ip}"


def _password_reset_email_key(ip: str, email: str) -> str:
    return f"{_PASSWORD_RESET_EMAIL_PREFIX}{ip}:{_email_hash(email)}"


def _password_reset_ip_key(ip: str) -> str:
    return f"{_PASSWORD_RESET_IP_PREFIX}{ip}"


def _password_forgot_email_key(email: str) -> str:
    return f"{_PASSWORD_FORGOT_EMAIL_PREFIX}{_email_hash(email)}"


def _password_forgot_ip_key(ip: str) -> str:
    return f"{_PASSWORD_FORGOT_IP_PREFIX}{ip}"


def _refresh_counter_key(ip: str, sub: str) -> str:
    # sub es un UUID opaco (no PII directa como el email): va crudo, no hasheado.
    return f"{_REFRESH_COUNTER_PREFIX}{ip}:{sub}"


def _chat_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_CHAT_COUNTER_PREFIX}{user_id}"


def _memory_export_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_MEMORY_EXPORT_COUNTER_PREFIX}{user_id}"


def _memory_wipe_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_MEMORY_WIPE_COUNTER_PREFIX}{user_id}"


def _memory_search_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_MEMORY_SEARCH_COUNTER_PREFIX}{user_id}"


def _account_delete_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_ACCOUNT_DELETE_COUNTER_PREFIX}{user_id}"


def _sessions_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_SESSIONS_COUNTER_PREFIX}{user_id}"


def _events_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_EVENTS_COUNTER_PREFIX}{user_id}"


def _gcal_sync_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_GCAL_SYNC_COUNTER_PREFIX}{user_id}"


def _gcal_link_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_GCAL_LINK_COUNTER_PREFIX}{user_id}"


def _tasks_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_TASKS_COUNTER_PREFIX}{user_id}"


def _reminders_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_REMINDERS_COUNTER_PREFIX}{user_id}"


# ---------------------------------------------------------------------------
# Login
# ---------------------------------------------------------------------------


async def check_login_rate_limit(store: TokenStore, *, ip: str, email: str) -> bool:
    """``True`` si el intento de login está permitido; ``False`` si hay lockout activo.

    NO incrementa el contador (eso lo hace ``register_login_failure`` ante un
    fallo). fail-open: si Redis cae, ``has_flag`` devuelve ``False`` y se permite.

    El resultado NO es función de la existencia del email: el contador sube ante
    CUALQUIER fallo (incluido email inexistente, por el diseño anti-enum del
    service), así que el lockout llega al mismo número de intentos exista o no.
    """
    return not await store.has_flag(_login_lockout_key(ip, email))


async def register_login_failure(store: TokenStore, *, ip: str, email: str) -> None:
    """Incrementa el contador de fallos; al cruzar el threshold activa el lockout.

    best-effort (fail-open): si Redis cae, ``incr_with_ttl`` devuelve 0 y no se
    activa el lockout (login sin freno, baseline pre-#63).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _login_counter_key(ip, email),
        ttl_seconds=settings.auth_login_window_seconds,
    )
    if count >= settings.auth_login_max_attempts:
        await store.set_flag(
            _login_lockout_key(ip, email),
            ttl_seconds=settings.auth_login_lockout_seconds,
        )


async def reset_login_rate_limit(store: TokenStore, *, ip: str, email: str) -> None:
    """Login exitoso: limpia contador + lockout de ese bucket (no queda "cerca")."""
    await store.delete(_login_counter_key(ip, email), _login_lockout_key(ip, email))


# ---------------------------------------------------------------------------
# Register (solo por IP — el email aún no existe)
# ---------------------------------------------------------------------------


async def check_register_rate_limit(store: TokenStore, *, ip: str) -> bool:
    """``True`` si el intento de register está permitido; ``False`` si excede el límite.

    A diferencia del login NO hay un lockout separado: se chequea + incrementa el
    contador en una sola operación (el register no tiene "fallo" a contabilizar
    aparte; cada POST cuenta). fail-open: si Redis cae, ``incr_with_ttl`` => 0,
    que es ``<`` al threshold => permite.
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _register_counter_key(ip),
        ttl_seconds=settings.auth_register_window_seconds,
    )
    return count <= settings.auth_register_max_attempts


async def check_google_rate_limit(store: TokenStore, *, ip: str) -> bool:
    """``True`` si el ``/auth/google`` está permitido; ``False`` si excede el límite.

    Mismo patrón que ``check_register_rate_limit`` (cada POST cuenta), con su propio
    bucket y techo (``AUTH_GOOGLE_*``). fail-open si Redis cae.
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _google_counter_key(ip),
        ttl_seconds=settings.auth_google_window_seconds,
    )
    return count <= settings.auth_google_max_attempts


async def check_password_reset_rate_limit(store: TokenStore, *, ip: str, email: str) -> bool:
    """``True`` si el ``/auth/password/reset`` está permitido (ADR-034 D4).

    Cada POST suma en los dos buckets, exista o no la cuenta: por IP y hash del mail
    (``AUTH_PASSWORD_RESET_MAX_ATTEMPTS``) y por IP (``AUTH_PASSWORD_RESET_IP_MAX_ATTEMPTS``),
    con la misma ventana. Pasa si los dos están bajo su techo. fail-open si Redis cae.

    El bucket del mail lleva la IP, como el del login: uno solo por mail dejaría que
    cualquiera, con 10 pedidos por hora, le trabe el reset a otra persona. Contra adivinar,
    el techo lo pone el código (5 intentos, ADR-034 D3) más los 3 códigos por hora.
    """
    settings = get_settings()
    window = settings.auth_password_reset_window_seconds
    by_email = await store.incr_with_ttl(_password_reset_email_key(ip, email), ttl_seconds=window)
    by_ip = await store.incr_with_ttl(_password_reset_ip_key(ip), ttl_seconds=window)
    return (
        by_email <= settings.auth_password_reset_max_attempts
        and by_ip <= settings.auth_password_reset_ip_max_attempts
    )


async def check_password_forgot_rate_limit(store: TokenStore, *, ip: str, email: str) -> bool:
    """``True`` si el ``/auth/password/forgot`` está permitido (ADR-034 D2).

    Dos buckets con la misma ventana, exista o no la cuenta: por IP
    (``AUTH_PASSWORD_FORGOT_IP_MAX_ATTEMPTS``) y por el hash del mail, sin la IP
    (``AUTH_PASSWORD_FORGOT_MAX_ATTEMPTS``). El del mail no lleva la IP a propósito: es lo
    que impide llenarle la bandeja a alguien desde muchas IPs.

    Primero la IP: si ya pasó su tope, corta sin sumar en el del mail. Si no, una sola IP
    podría gastarle los pedidos a cualquier cuenta con POSTs que igual reciben 429. Lo que
    queda aceptado: alguien que pasa el chequeo de IP puede gastar los pedidos de un mail
    ajeno (3 por hora), y la persona espera a la ventana siguiente. fail-open si Redis cae.
    """
    settings = get_settings()
    window = settings.auth_password_forgot_window_seconds
    by_ip = await store.incr_with_ttl(_password_forgot_ip_key(ip), ttl_seconds=window)
    if by_ip > settings.auth_password_forgot_ip_max_attempts:
        return False
    by_email = await store.incr_with_ttl(_password_forgot_email_key(email), ttl_seconds=window)
    return by_email <= settings.auth_password_forgot_max_attempts


# ---------------------------------------------------------------------------
# Refresh (por (ip, sub) — el sub sale del refresh decodificado)
# ---------------------------------------------------------------------------


async def check_refresh_rate_limit(store: TokenStore, *, ip: str, sub: str) -> bool:
    """``True`` si el ``/auth/refresh`` está permitido; ``False`` si excede el límite.

    Mismo patrón que ``check_register_rate_limit``: chequea + incrementa el contador
    en una sola operación (cada POST cuenta como un intento). El bucket es ``(ip,
    sub)`` para no acoplar usuarios distintos detrás de una misma IP ni una misma
    sesión entre IPs. fail-open: si Redis cae, ``incr_with_ttl`` => 0, que es ``<``
    al threshold => permite (baseline sin freno, nunca auto-DoS).

    El ``sub`` es un UUID opaco (no PII directa como el email): va crudo en la key,
    sin hashear (ver ``_refresh_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _refresh_counter_key(ip, sub),
        ttl_seconds=settings.auth_refresh_window_seconds,
    )
    return count <= settings.auth_refresh_max_attempts


# ---------------------------------------------------------------------------
# Chat (por user_id — del CurrentUser autenticado)
# ---------------------------------------------------------------------------


async def check_chat_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el turno de chat está permitido; ``False`` si excede el límite.

    Bucket por ``user_id`` (el JWT ya lo autenticó): el freno es por usuario, no por
    IP, así no penaliza a varios usuarios tras un NAT compartido. Chequea +
    incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0 =>
    permite (baseline sin freno).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_chat_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _chat_counter_key(user_id),
        ttl_seconds=settings.chat_window_seconds,
    )
    return count <= settings.chat_max_requests


async def charge_chat_tool_writes(store: TokenStore, *, user_id: str, writes: int) -> None:
    """Carga la presión de escrituras de tools de un turno al MISMO bucket del chat.

    El freno de ``check_chat_rate_limit`` cuenta 1 por request, pero un turno con tools
    puede ejecutar hasta ``MAX_TOOL_CALLS_PER_TURN`` (=8, ADR-039 D3) escrituras a DB
    en una sola request (amplificación de escritura). Para que el rate-limit refleje esa
    presión real, DESPUÉS del turno se cargan ``writes`` puntos EXTRA al bucket por usuario
    (cada action ejecutada = 1 punto más, además del +1 que ya contó la request). Así un
    atacante que maximice tool calls agota su ventana mucho antes que con el conteo por-turno
    crudo: la carga acumulada empuja ``check_chat_rate_limit`` del siguiente turno por encima
    del techo.

    Best-effort y post-turno: se llama DESPUÉS de responder (no bloquea ni rechaza ESTE
    turno, que ya pasó el gate); la carga afecta los turnos siguientes de la ventana. ``writes
    <= 0`` => no-op (un turno conversacional sin tools no carga nada extra). fail-open
    heredado de ``incr_with_ttl`` (Redis caído => 0, sin freno).
    """
    if writes <= 0:
        return
    await store.incr_with_ttl(
        _chat_counter_key(user_id),
        ttl_seconds=get_settings().chat_window_seconds,
        amount=writes,
    )


# ---------------------------------------------------------------------------
# Memory export (por user_id — del CurrentUser autenticado)
# ---------------------------------------------------------------------------


async def check_memory_export_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el export de memoria está permitido; ``False`` si excede el límite.

    Bucket por ``user_id`` para el endpoint más caro (descifra las 3 capas sin
    paginar): un techo de pocas por hora corta el abuso sin molestar un export
    legítimo. Chequea + incrementa en una sola op. fail-open: si Redis cae,
    ``incr_with_ttl`` => 0 => permite (baseline sin freno).

    Lo comparten ``GET /v1/memory/export`` y ``GET /v1/users/me/export``: las dos
    descifran las mismas 3 capas, así que alternarlas no duplica el techo.

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_memory_export_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _memory_export_counter_key(user_id),
        ttl_seconds=settings.memory_export_window_seconds,
    )
    return count <= settings.memory_export_max_requests


# ---------------------------------------------------------------------------
# Memory wipe (por user_id — del CurrentUser autenticado)
# ---------------------------------------------------------------------------


async def check_memory_wipe_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el wipe (execute) está permitido; ``False`` si excede el límite.

    Bucket por ``user_id`` para la operación DESTRUCTIVA e irreversible: un techo
    bajo por hora corta el abuso/scripting sin molestar un wipe legítimo (raro).
    Solo gatea el execute; el preview (``?dry_run=true``) no consume cuota.
    Chequea + incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl``
    => 0 => permite (baseline sin freno).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_memory_wipe_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _memory_wipe_counter_key(user_id),
        ttl_seconds=settings.memory_wipe_window_seconds,
    )
    return count <= settings.memory_wipe_max_requests


# ---------------------------------------------------------------------------
# Borrado de cuenta (por user_id — del CurrentUser autenticado)
# ---------------------------------------------------------------------------


async def check_account_delete_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el borrado de cuenta está permitido; ``False`` si excede el límite.

    Bucket por ``user_id`` para ``DELETE /v1/users/me``. Cuenta CADA intento, con la
    contraseña correcta o no: con un access robado, el techo frena el brute force de la
    contraseña (cada intento fallido corre bcrypt). Chequea + incrementa en una sola op.
    fail-open: si Redis cae, ``incr_with_ttl`` => 0 => permite (baseline sin freno).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_account_delete_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _account_delete_counter_key(user_id),
        ttl_seconds=settings.account_delete_window_seconds,
    )
    return count <= settings.account_delete_max_requests


# ---------------------------------------------------------------------------
# Contraseña y sesiones de la cuenta propia (por user_id)
# ---------------------------------------------------------------------------
# Cambiar y crear la contraseña comparten el bucket y cuentan CADA intento, acertado o no:
# con un access robado, el techo frena el brute force de la contraseña actual. Cerrar las
# otras sesiones va aparte: quedarse sin intentos de contraseña no puede impedir cortar una
# sesión ajena.
#
# Se cuenta primero por sesión (``sid``) y después por cuenta, con más margen: una sesión que
# se pasó deja de sumar en la cuenta, así que quien robó una no bloquea a la dueña en otra, y
# el techo de la cuenta vale aunque cada éxito estrene ``sid``. Fallan CERRADO: sin Redis no
# habría límite para probar contraseñas, y cortar las sesiones tampoco se podría.
_PASSWORD_CHANGE_COUNTER_PREFIX = "auth:ratelimit:password_change:"  # noqa: S105
PASSWORD_CHANGE_MAX_REQUESTS = 5
PASSWORD_CHANGE_MAX_PER_USER = 15
PASSWORD_CHANGE_WINDOW_SECONDS = 900
_REVOKE_SESSIONS_COUNTER_PREFIX = "auth:ratelimit:revoke_sessions:"
REVOKE_SESSIONS_MAX_REQUESTS = 10
REVOKE_SESSIONS_MAX_PER_USER = 30
REVOKE_SESSIONS_WINDOW_SECONDS = 3600


async def _within_session_and_user(
    store: TokenStore, key: str, sid: str | None, *, per_session: int, per_user: int, window: int
) -> bool:
    for bucket, limit in ((f"{key}:{sid or 'sin-sid'}", per_session), (key, per_user)):
        count = await store.incr_with_ttl(bucket, ttl_seconds=window)
        if count == 0:
            raise TokenStoreUnavailableError("token store no disponible")
        if count > limit:
            return False
    return True


async def check_password_change_rate_limit(
    store: TokenStore, *, user_id: str, sid: str | None
) -> bool:
    """``True`` si puede probar otro cambio de contraseña; ``False`` si excede.

    Sin Redis levanta ``TokenStoreUnavailableError``.
    """
    return await _within_session_and_user(
        store,
        f"{_PASSWORD_CHANGE_COUNTER_PREFIX}{user_id}",
        sid,
        per_session=PASSWORD_CHANGE_MAX_REQUESTS,
        per_user=PASSWORD_CHANGE_MAX_PER_USER,
        window=PASSWORD_CHANGE_WINDOW_SECONDS,
    )


async def check_revoke_sessions_rate_limit(
    store: TokenStore, *, user_id: str, sid: str | None
) -> bool:
    """``True`` si puede cerrar las otras sesiones; ``False`` si excede.

    Sin Redis levanta ``TokenStoreUnavailableError``.
    """
    return await _within_session_and_user(
        store,
        f"{_REVOKE_SESSIONS_COUNTER_PREFIX}{user_id}",
        sid,
        per_session=REVOKE_SESSIONS_MAX_REQUESTS,
        per_user=REVOKE_SESSIONS_MAX_PER_USER,
        window=REVOKE_SESSIONS_WINDOW_SECONDS,
    )


# ---------------------------------------------------------------------------
# Memory search (por user_id — del CurrentUser autenticado)
# ---------------------------------------------------------------------------


async def check_memory_search_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la búsqueda de memoria está permitida; ``False`` si excede el límite.

    Bucket por ``user_id`` para el endpoint que dispara el pipeline caro
    embed por API (costo por token) → ANN en cada query. Un techo amplio por
    minuto corta el abuso sin molestar la búsqueda interactiva legítima. Chequea +
    incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0 =>
    permite (baseline sin freno, nunca auto-DoS).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin hashear
    (ver ``_memory_search_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _memory_search_counter_key(user_id),
        ttl_seconds=settings.memory_search_window_seconds,
    )
    return count <= settings.memory_search_max_requests


# ---------------------------------------------------------------------------
# Sessions (por user_id — del CurrentUser autenticado, issue #208)
# ---------------------------------------------------------------------------


async def check_sessions_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la request a ``/v1/sessions`` esta permitida; ``False`` si excede el limite.

    UN solo bucket por ``user_id`` compartido por las 3 rutas (list/get/close): el
    JWT ya autentico al caller, asi que el freno es por usuario (no por IP) y no
    penaliza a varios usuarios tras un NAT compartido. Las 3 son ops baratas, asi
    que un techo unico amplio corta el scripting abusivo sin molestar el uso
    legitimo (p.ej. polling de un cliente). Chequea + incrementa en una sola op.
    fail-open: si Redis cae, ``incr_with_ttl`` => 0 => permite (baseline sin freno,
    nunca auto-DoS).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_sessions_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _sessions_counter_key(user_id),
        ttl_seconds=settings.sessions_window_seconds,
    )
    return count <= settings.sessions_max_requests


# ---------------------------------------------------------------------------
# Events (por user_id — del CurrentUser autenticado, dominio Agenda ADR-023)
# ---------------------------------------------------------------------------


async def check_events_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la request a ``/v1/events`` esta permitida; ``False`` si excede el limite.

    UN solo bucket por ``user_id`` compartido por las 4 rutas (list/create/patch/delete):
    el JWT ya autentico al caller, asi que el freno es por usuario (no por IP) y no
    penaliza a varios usuarios tras un NAT compartido. Un techo unico amplio corta el
    scripting abusivo del CRUD de agenda sin molestar el uso interactivo legitimo.
    Chequea + incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0
    => permite (baseline sin freno, nunca un auto-DoS).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_events_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _events_counter_key(user_id),
        ttl_seconds=settings.events_window_seconds,
    )
    return count <= settings.events_max_requests


async def check_google_calendar_sync_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el pedido de sincronización de Google Calendar está permitido (ADR-041 D5).

    Un bucket por ``user_id``: cada pedido le habla a Google, así que el techo es bajo
    (``GOOGLE_CALENDAR_SYNC_MAX_REQUESTS`` por ``GOOGLE_CALENDAR_SYNC_WINDOW_SECONDS``).
    Chequea + incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0.
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _gcal_sync_counter_key(user_id),
        ttl_seconds=settings.google_calendar_sync_window_seconds,
    )
    return count <= settings.google_calendar_sync_max_requests


async def check_google_calendar_link_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si conectar o desconectar Google Calendar está permitido (ADR-041).

    Un bucket por ``user_id`` compartido por ``POST`` y ``DELETE`` de
    ``/v1/integrations/google-calendar`` (``GOOGLE_CALENDAR_LINK_MAX_REQUESTS`` por
    ``GOOGLE_CALENDAR_LINK_WINDOW_SECONDS``). fail-open si Redis cae.
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _gcal_link_counter_key(user_id),
        ttl_seconds=settings.google_calendar_link_window_seconds,
    )
    return count <= settings.google_calendar_link_max_requests


# ---------------------------------------------------------------------------
# Tasks (por user_id — del CurrentUser autenticado, dominio TAREAS Fase D1)
# ---------------------------------------------------------------------------


async def check_tasks_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la request a ``/v1/tasks`` esta permitida; ``False`` si excede el limite.

    UN solo bucket por ``user_id`` compartido por las 5 rutas del dashboard "Hoy"
    (``GET``/``PATCH``/``DELETE`` ``/v1/tasks`` + ``GET`` ``/v1/suggestions`` +
    ``GET`` ``/v1/recap``):
    el JWT ya autentico al caller, asi que el freno es por usuario (no por IP) y no
    penaliza a varios usuarios tras un NAT compartido. Un techo unico amplio corta el
    scripting abusivo sin molestar el uso interactivo legitimo. Ojo al multiplicador:
    una carga del dashboard dispara 3 hits (``/tasks`` + ``/suggestions`` + ``/recap``)
    sobre este bucket, asi que con ``TASKS_MAX_REQUESTS`` (120) por ``TASKS_WINDOW_SECONDS``
    (60s) quedan ~40 cargas/min de headroom antes del 429. Chequea + incrementa en una
    sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0 => permite (baseline sin
    freno, nunca un auto-DoS).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_tasks_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _tasks_counter_key(user_id),
        ttl_seconds=settings.tasks_window_seconds,
    )
    return count <= settings.tasks_max_requests


# ---------------------------------------------------------------------------
# Reminders (por user_id — del CurrentUser autenticado, dominio Recordatorios)
# ---------------------------------------------------------------------------


async def check_reminders_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la request a ``/v1/reminders`` esta permitida; ``False`` si excede el limite.

    UN solo bucket por ``user_id`` compartido por las 4 rutas (list/create/patch/delete):
    el JWT ya autentico al caller, asi que el freno es por usuario (no por IP) y no
    penaliza a varios usuarios tras un NAT compartido. Un techo unico amplio corta el
    scripting abusivo del CRUD de recordatorios sin molestar el uso interactivo legitimo.
    Chequea + incrementa en una sola op. fail-open: si Redis cae, ``incr_with_ttl`` => 0
    => permite (baseline sin freno, nunca un auto-DoS).

    El ``user_id`` es un UUID opaco (no PII directa): va crudo en la key, sin
    hashear (ver ``_reminders_counter_key``).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _reminders_counter_key(user_id),
        ttl_seconds=settings.reminders_window_seconds,
    )
    return count <= settings.reminders_max_requests


# ---------------------------------------------------------------------------
# Voz (por user_id — del CurrentUser autenticado, ADR-029)
# ---------------------------------------------------------------------------
# Un bucket por sentido: transcribir (STT) y sintetizar (TTS) se cuentan aparte, así un
# turno hablado (uno de cada uno) no agota la cuota del otro. Mismo criterio que el
# resto: el ``user_id`` es un UUID opaco y va crudo en la key; fail-open si Redis cae.
_VOICE_STT_COUNTER_PREFIX = "voice:ratelimit:stt:"
_VOICE_TTS_COUNTER_PREFIX = "voice:ratelimit:tts:"


def _voice_stt_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_VOICE_STT_COUNTER_PREFIX}{user_id}"


def _voice_tts_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_VOICE_TTS_COUNTER_PREFIX}{user_id}"


async def check_voice_stt_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la transcripción está permitida; ``False`` si excede el límite.

    Bucket por ``user_id`` para ``POST /v1/voice/transcriptions``: cada request le
    manda audio a un proveedor que cobra por minuto. Chequea + incrementa en una sola
    op. fail-open: si Redis cae, ``incr_with_ttl`` => 0 => permite (baseline sin freno).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _voice_stt_counter_key(user_id),
        ttl_seconds=settings.voice_stt_window_seconds,
    )
    return count <= settings.voice_stt_max_requests


async def check_voice_tts_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si la síntesis está permitida; ``False`` si excede el límite.

    Bucket por ``user_id`` para ``POST /v1/voice/speech``, aparte del de la
    transcripción. Chequea + incrementa en una sola op. fail-open: si Redis cae,
    ``incr_with_ttl`` => 0 => permite (baseline sin freno).
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        _voice_tts_counter_key(user_id),
        ttl_seconds=settings.voice_tts_window_seconds,
    )
    return count <= settings.voice_tts_max_requests


# ---------------------------------------------------------------------------
# Aviso de prueba (por user_id, ADR-042)
# ---------------------------------------------------------------------------
# Cada ``POST /v1/push/test`` manda un aviso a todos los dispositivos de la persona y un
# pedido a cada servicio de push: un techo chico corta el abuso. fail-open si Redis cae.
_PUSH_TEST_COUNTER_PREFIX = "push:ratelimit:test:"
_PUSH_ACTION_COUNTER_PREFIX = "push:ratelimit:action:"


def _push_test_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_PUSH_TEST_COUNTER_PREFIX}{user_id}"


async def check_push_test_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el aviso de prueba está permitido; ``False`` si excede el límite."""
    settings = get_settings()
    count = await store.incr_with_ttl(
        _push_test_counter_key(user_id),
        ttl_seconds=settings.push_test_window_seconds,
    )
    return count <= settings.push_test_max_requests


async def check_push_action_rate_limit(store: TokenStore, *, key: str) -> bool:
    """``True`` si el botón de un aviso está permitido para ``key``; ``False`` si excede.

    ``POST /v1/push/actions`` no tiene sesión (el token de acción es la autorización). El
    router pasa ``ip:<ip>`` para los tokens que no sirven y ``user:<id>`` para los válidos,
    así la basura no gasta el bucket de nadie. fail-open si Redis cae.
    """
    settings = get_settings()
    count = await store.incr_with_ttl(
        f"{_PUSH_ACTION_COUNTER_PREFIX}{key}",
        ttl_seconds=settings.push_action_window_seconds,
    )
    return count <= settings.push_action_max_requests


# ---------------------------------------------------------------------------
# Cobro (por user_id, ADR-043)
# ---------------------------------------------------------------------------
# ``POST /v1/billing/checkout`` y ``/sync`` le hablan a Mercado Pago en cada pedido: un
# bucket por usuario compartido entre los dos. La baja no se frena (Res. 316/2018: baja
# simple). fail-open si Redis cae.
_BILLING_COUNTER_PREFIX = "billing:ratelimit:"


def _billing_counter_key(user_id: str) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_BILLING_COUNTER_PREFIX}{user_id}"


async def check_billing_rate_limit(store: TokenStore, *, user_id: str) -> bool:
    """``True`` si el pedido de cobro está permitido; ``False`` si excede el límite."""
    settings = get_settings()
    count = await store.incr_with_ttl(
        _billing_counter_key(user_id),
        ttl_seconds=settings.billing_checkout_window_seconds,
    )
    return count <= settings.billing_checkout_max_requests


# El webhook de Mercado Pago no tiene sesión: un tope liviano por IP frena el ruido de
# alguien que le pega sin firma (cada pedido válido le habla a Mercado Pago). Holgado para
# los reintentos de Mercado Pago. fail-open si Redis cae.
_BILLING_WEBHOOK_COUNTER_PREFIX = "billing:ratelimit:webhook:"
BILLING_WEBHOOK_MAX_REQUESTS = 120
BILLING_WEBHOOK_WINDOW_SECONDS = 60


async def check_billing_webhook_rate_limit(store: TokenStore, *, ip: str) -> bool:
    """``True`` si el webhook está permitido para ``ip``; ``False`` si excede."""
    count = await store.incr_with_ttl(
        f"{_BILLING_WEBHOOK_COUNTER_PREFIX}{ip}", ttl_seconds=BILLING_WEBHOOK_WINDOW_SECONDS
    )
    return count <= BILLING_WEBHOOK_MAX_REQUESTS


# El otorgamiento manual de Premium (``PATCH /v1/admin/users/plan``): un tope por admin, así
# un token de admin robado no sirve para enumerar mails de cuentas. fail-open si Redis cae.
_ADMIN_PLAN_COUNTER_PREFIX = "admin:ratelimit:plan:"
ADMIN_PLAN_MAX_REQUESTS = 30
ADMIN_PLAN_WINDOW_SECONDS = 600


async def check_admin_plan_rate_limit(store: TokenStore, *, admin_id: str) -> bool:
    """``True`` si el admin puede cambiar otro plan; ``False`` si excede."""
    count = await store.incr_with_ttl(
        f"{_ADMIN_PLAN_COUNTER_PREFIX}{admin_id}", ttl_seconds=ADMIN_PLAN_WINDOW_SECONDS
    )
    return count <= ADMIN_PLAN_MAX_REQUESTS
