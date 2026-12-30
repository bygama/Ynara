"""Store de tokens: blocklist de jti, revocación por familia y por usuario, y contadores.

Issue #63 (blocklist + rate-limit), item 1 de #142 (familia ``sid``) y el borrado de
cuenta (revocación de TODAS las sesiones de un ``sub``, ``revoke_user``).

``TokenStore`` es un ``Protocol`` chico (espejo de ``LLMClient``) con dos
implementaciones:

- ``RedisTokenStore`` (prod): envuelve el ``redis.asyncio.Redis`` singleton de
  ``app.state.redis``. Cada operación es **fail-OPEN**: si Redis cae, las reads
  devuelven el valor seguro (``False`` / "no bloqueado") y las writes son
  best-effort (loguean WARNING y siguen). Justificación: Redis acá es una capa de
  hardening (revocación anticipada + rate-limit), NO la raíz de confianza (esa es
  la firma JWT, que no depende de Redis) ni la fuente de disponibilidad. Una
  caída de Redis vuelve al baseline pre-#63 (JWT stateless puro, sin rate-limit),
  no a una caída total de auth.

  Excepciones, que fallan **cerrado** y levantan ``TokenStoreUnavailableError``:

  - El límite de intentos de contraseña (``app/core/ratelimit.py``) también falla cerrado:
    ``incr_with_ttl`` devuelve 0 solo cuando Redis no respondió.
  - ``raise_user_epoch`` (la copia de la época de sesión, ADR-032 D5): si no se puede
    escribir, quien corta las sesiones cancela su transacción en vez de dejar vivos los
    access viejos.
  - ``claim_google_token`` (el uso único del ID token de Google, ADR-032 D1): un token que
    no se puede marcar como usado no se acepta.
  - ``put_delete_challenge`` / ``consume_delete_challenge`` (el desafío del borrado de
    cuenta con Google, ADR-032 D6): sin Redis no se puede confirmar, y el borrado da 503.
    ``put_password_challenge`` / ``consume_password_challenge`` son lo mismo para crear la
    contraseña de una cuenta que entra con Google, con otra key.

- ``InMemoryTokenStore`` (tests): un ``dict`` con expiries simulados, sin red y
  sin ``fakeredis``. Determinista; expone ``advance(seconds)`` para simular TTL
  sin ``sleep`` real.

Regla #4: los logs de fallo de Redis usan SOLO ``type(exc).__name__`` (nunca el
DSN, ``str(exc)`` ni el jti/token crudo), espejo de ``health.check_redis``.
"""

from __future__ import annotations

import hashlib
import logging
import time
from typing import TYPE_CHECKING, NamedTuple, Protocol, runtime_checkable

import sentry_sdk

if TYPE_CHECKING:
    from redis.asyncio import Redis

logger = logging.getLogger(__name__)

# Prefijo de las keys de blocklist. El rate-limit arma sus propias keys (ver
# app/core/ratelimit.py); este prefijo es solo de la blocklist de jti.
_BLOCKLIST_PREFIX = "auth:blocklist:jti:"

# Revocacion a nivel familia (sid), item 1 de #142: mata el access + todos los
# refresh de una sesion de una. TTL = vida del refresh (la familia sobrevive a
# cualquier jti individual).
_FAMILY_REVOKED_PREFIX = "auth:revoked_family:"
# Marker de gracia post-rotacion (item 1 de #142): vive corto (grace seconds).
# Su VALOR es el jti del refresh sucesor, para que un retry benigno dentro de la
# ventana sea idempotente (re-rotar en vez de 401/family-revoke). NO es un token
# crudo (es un jti, un marker), asi que guardar el valor respeta la regla #4.
_ROTATED_GRACE_PREFIX = "auth:rotated_grace:"
# Revocacion a nivel usuario (``sub``): la escribe ``DELETE /v1/users/me`` y mata de una
# TODAS las sesiones de la persona (no hay indice sid -> user para revocarlas una por
# una). El ``sub`` es un UUID opaco (no PII directa): va crudo en la key, mismo criterio
# que los buckets de rate-limit por user_id. Mismo formato que auth:revoked_family:.
# TTL (lo pone el caller, ver USER_REVOCATION_MARGIN_SECONDS en
# app/api/v1/users.py) = vida del access + 300 s de margen: el margen cubre un access
# emitido por un refresh concurrente con el borrado, que vence un poco despues que uno
# emitido antes. Vencida la marca ya no sobrevive ningun access de ese sub; el refresh
# lo frena ademas la DB.
_USER_REVOKED_PREFIX = "auth:revoked_user:"
# Copia de ``users.session_epoch`` (ADR-032 D5): la lee ``get_current_claims`` en el mismo
# MGET que las revocaciones, para rechazar un access de una época vieja sin leer la base.
# Valor = la época (entero); TTL = vida del access + margen (``session_epoch_ttl_seconds``).
_USER_EPOCH_PREFIX = "auth:user_epoch:"
# Uso único del ID token de Google (ADR-032 D1): marca el ``jti`` del token hasta que deja
# de valer. La key lleva el SHA-256 del ``jti`` (largo acotado; el ``jti`` no es secreto,
# pero no hace falta guardarlo crudo).
_GOOGLE_JTI_PREFIX = "auth:google_jti:"
# Desafío del borrado de cuenta con Google (ADR-032 D6): uno por usuario (``user_id``
# opaco en la key, como ``auth:revoked_user:``). El valor es el SHA-256 del ``nonce``, que
# vuelve dentro del ID token; pedir uno nuevo reemplaza al anterior.
_DELETE_CHALLENGE_PREFIX = "users:delete_challenge:"
# Lo mismo, para crear una contraseña en una cuenta de Google. Key propia: un token pedido
# para una cosa no puede confirmar la otra.
_PASSWORD_CHALLENGE_PREFIX = "auth:password_challenge:"  # noqa: S105 (prefijo de key)
# Código de recuperación de la contraseña (ADR-034 D3): uno por usuario (``user_id`` opaco
# en la key). Es un hash con el SHA-256 del código (``h``) y los intentos fallidos (``n``);
# pedir uno nuevo reemplaza al anterior y reinicia los intentos.
_PASSWORD_RESET_PREFIX = "auth:password_reset:"  # noqa: S105 (prefijo de key, no una credencial)
# Cuándo se cortaron los códigos del usuario (cambió la contraseña), en milisegundos Unix. El
# código lo genera el worker: uno pedido antes del corte puede llegar a guardarse después.
_PASSWORD_RESET_CUT_PREFIX = "auth:password_reset_cut:"  # noqa: S105 (prefijo de key)
# Más que lo que un pedido puede esperar en la cola (vence a los 30 minutos).
PASSWORD_RESET_CUT_TTL_SECONDS = 3600

# Sube la copia de la época solo si la nueva no es menor (SET con EX). Dos cortes
# concurrentes pueden escribir en desorden; sin el "solo si no es menor", una escritura
# tardía de una época vieja revivía los access que el corte más nuevo había matado. Con
# una época igual se reescribe para renovar el TTL (un corte que se deshizo y se repitió
# tiene que cubrir los access desde el segundo). Un valor que no es número cuenta como -1.
# Devuelve lo que había (época y milisegundos de vida; -1 si nada), para poder reponerlo.
_RAISE_EPOCH_LUA = (
    'local cur = tonumber(redis.call("GET", KEYS[1])) or -1\n'
    'local ttl = redis.call("PTTL", KEYS[1])\n'
    "if tonumber(ARGV[1]) >= cur then\n"
    '  redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])\n'
    "end\n"
    "return {cur, ttl}"
)

# Deshace la copia de una época que no llegó a la base: solo si todavía vale esa, repone la
# anterior con la vida que le quedaba, o borra la key si no había. Borrarla siempre revivía los
# access que un corte anterior ya había matado.
_RESTORE_EPOCH_LUA = (
    'if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end\n'
    "if tonumber(ARGV[3]) > 0 then\n"
    '  redis.call("SET", KEYS[1], ARGV[2], "PX", ARGV[3])\n'
    "else\n"
    '  redis.call("DEL", KEYS[1])\n'
    "end\n"
    "return 1"
)

# Baja una copia que quedó por delante de la base hasta la época de la fila, con la vida que le
# quedaba. No la borra: los access que un corte anterior ya mató tienen que seguir muertos.
_LOWER_EPOCH_LUA = (
    'local cur = tonumber(redis.call("GET", KEYS[1]))\n'
    "if not cur or cur <= tonumber(ARGV[1]) then return 0 end\n"
    'redis.call("SET", KEYS[1], ARGV[1], "KEEPTTL")\n'
    "return 1"
)

# Borra la key solo si todavía tiene ese valor; devuelve 1 si la borró. Lo usan
# ``consume_delete_challenge`` y ``consume_password_challenge``: consumen el desafío una sola
# vez, comparando y borrando en un solo paso (dos pedidos con el mismo nonce: uno solo recibe 1).
_DEL_IF_EQUALS_LUA = (
    'if redis.call("GET", KEYS[1]) == ARGV[1] then\n'
    '  return redis.call("DEL", KEYS[1])\n'
    "end\n"
    "return 0"
)

# Guarda el código de recuperación: borra el anterior, escribe hash e intentos en cero y
# pone la TTL, todo en un paso. Si se pidió antes del último corte (KEYS[2]), no lo guarda.
_PUT_RESET_CODE_LUA = (
    'local cut = tonumber(redis.call("GET", KEYS[2]))\n'
    "if cut and tonumber(ARGV[3]) <= cut then return 0 end\n"
    'redis.call("DEL", KEYS[1])\n'
    'redis.call("HSET", KEYS[1], "h", ARGV[1], "n", 0)\n'
    'redis.call("EXPIRE", KEYS[1], ARGV[2])\n'
    "return 1"
)

# Borra el código pendiente y deja la marca del corte, en un paso.
_CUT_RESET_CODES_LUA = (
    'redis.call("DEL", KEYS[1])\nredis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[2])\nreturn 1'
)

# Consume el código de recuperación: si el hash coincide lo borra y devuelve 1. Si no,
# suma un intento y, al llegar al tope (ARGV[2]), lo borra; devuelve 0. Comparar y borrar
# en un solo paso: dos pedidos con el código correcto no lo usan dos veces, y un intento
# errado no lo quema antes del tope.
_CONSUME_RESET_CODE_LUA = (
    'local h = redis.call("HGET", KEYS[1], "h")\n'
    "if not h then return 0 end\n"
    "if h == ARGV[1] then\n"
    '  redis.call("DEL", KEYS[1])\n'
    "  return 1\n"
    "end\n"
    'local n = redis.call("HINCRBY", KEYS[1], "n", 1)\n'
    'if n >= tonumber(ARGV[2]) then redis.call("DEL", KEYS[1]) end\n'
    "return 0"
)

# INCR + EXPIRE atómico para el contador de rate-limit (fixed-window). El EXPIRE
# corre SOLO en el primer incr (``c == 1``), así la ventana no se reinicia en cada
# golpe. Un INCR seguido de un EXPIRE por separado NO es atómico: si el proceso
# muere o el EXPIRE falla en el medio, la key queda huérfana (sin TTL) y el
# contador no expira nunca. El script lo hace en un único round-trip indivisible
# y NO usa ``EXPIRE NX`` (que exige Redis SERVER >= 7); funciona desde Redis 2.6.
_INCR_WITH_TTL_LUA = (
    'local c = redis.call("INCRBY", KEYS[1], ARGV[2])\n'
    'if c == tonumber(ARGV[2]) then redis.call("EXPIRE", KEYS[1], ARGV[1]) end\n'
    "return c"
)

# Rate-limit del alerting de fail-open (item 2 de #142): a lo sumo 1
# ``capture_message`` cada ~60s POR nombre de op. El gate vive en memoria del
# proceso (``time.monotonic()``) y NO puede apoyarse en Redis: Redis es justo lo
# que está caído cuando este alerting dispara.
_DEGRADED_ALERT_WINDOW_SECONDS = 60.0
# op-name -> último monotonic en que se emitió un capture_message para esa op.
# El estado es POR-PROCESO (dict en memoria del worker), intencional bajo el
# despliegue single-worker actual: 1 alert por op por ventana. Con N workers el
# gate NO se comparte (no puede apoyarse en Redis, que es lo que está caído), así
# que se esperan hasta N alerts por ventana (uno por proceso). Aceptable: el
# objetivo es acotar el ruido, no garantizar exactamente-uno global.
_last_degraded_alert: dict[str, float] = {}


class TokenStoreUnavailableError(Exception):
    """Redis no respondió en una operación que falla cerrado.

    Son ``raise_user_epoch`` y ``claim_google_token``.

    Regla #4: se levanta sin el detalle de Redis; la causa queda en ``__cause__``.
    """


class SessionStatus(NamedTuple):
    """Estado de un token en un solo round-trip (``session_status``).

    Las tres revocaciones de ``auth_status`` más la copia de la época de sesión del
    usuario (``None`` si no hay copia, no se pidió el ``sub`` o Redis cayó).
    """

    jti_revoked: bool
    family_revoked: bool
    user_revoked: bool
    user_epoch: int | None


class EpochCopy(NamedTuple):
    """La copia de la época que había antes de subirla, con la vida que le quedaba."""

    epoch: int
    ttl_ms: int


@runtime_checkable
class TokenStore(Protocol):
    """Contrato del store de tokens: blocklist + revocaciones + contadores genéricos.

    Las primitivas genéricas (``incr_with_ttl`` / ``set_flag`` / ``has_flag`` /
    ``delete``) las usa el rate-limit; ``revoke`` / ``is_revoked`` son
    convenience de la blocklist (delegan en ``set_flag`` / ``has_flag`` con el
    prefijo ``auth:blocklist:jti:``). ``revoke_family`` (prefijo
    ``auth:revoked_family:``) mata una sesión; ``revoke_user`` (prefijo
    ``auth:revoked_user:``) mata TODAS las de un ``sub``. ``auth_status`` lee las tres
    en un solo round-trip.
    """

    # --- Blocklist (convenience) ---
    async def revoke(self, jti: str, *, ttl_seconds: int) -> None:
        """Blocklistea un ``jti`` por ``ttl_seconds`` (no-op si ttl <= 0)."""
        ...

    async def revoke_if_absent(self, jti: str, *, ttl_seconds: int) -> bool:
        """Claim atómico: blocklistea el ``jti`` SOLO si no estaba ya revocado.

        Devuelve ``True`` si ESTE caller ganó la carrera (lo seteó él), ``False``
        si el ``jti`` ya estaba blocklisteado. Cierra el TOCTOU del refresh
        (``is_revoked`` + ``revoke`` por separado dejaban una ventana donde dos
        rotaciones concurrentes del mismo refresh pasaban ambas). ``ttl_seconds <=
        0`` (token ya expirado) -> ``True`` sin escribir.
        """
        ...

    async def is_revoked(self, jti: str) -> bool:
        """``True`` si el ``jti`` está blocklisteado (y no expiró)."""
        ...

    # --- Familia (sid) + grace marker (item 1 de #142) ---
    async def revoke_family(self, sid: str, *, ttl_seconds: int) -> None:
        """Revoca la familia entera (``sid``): mata access + todos los refresh de la sesion."""
        ...

    async def is_family_revoked(self, sid: str) -> bool:
        """``True`` si la familia (``sid``) está revocada (y no expiró)."""
        ...

    async def set_grace_marker(self, old_jti: str, successor_jti: str, *, ttl_seconds: int) -> None:
        """Marca ``old_jti`` como recién-rotado, guardando el jti del sucesor.

        El sucesor habilita la idempotencia del retry benigno (un reenvío del
        mismo refresh dentro de la ventana de gracia se trata como reintento, no
        como reuse). No-op si ttl <= 0.
        """
        ...

    async def get_grace_marker(self, old_jti: str) -> str | None:
        """Devuelve el ``successor_jti`` si ``old_jti`` está dentro del grace; si no, ``None``."""
        ...

    # --- Usuario (sub): borrado de cuenta ---
    async def revoke_user(self, sub: str, *, ttl_seconds: int) -> None:
        """Revoca TODAS las sesiones del ``sub`` por ``ttl_seconds`` (no-op si ttl <= 0)."""
        ...

    async def auth_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> tuple[bool, bool, bool]:
        """Devuelve ``(jti_revocado, family_revocada, user_revocado)`` en UN round-trip.

        Reemplaza el ``is_revoked(jti)`` + ``is_family_revoked(sid)`` + el chequeo del
        ``sub`` por separado en el hot-path de ``get_current_claims`` (cada request
        autenticado): un solo ``MGET`` con las keys presentes. Los tres son obligatorios
        (sin default): cada caller dice explícitamente qué chequea. Si ``jti``/``sid``/``sub``
        es ``None`` (token viejo sin ese claim, o el caller no quiere ese chequeo), ese
        componente devuelve ``False`` (skip). fail-OPEN: si Redis cae,
        ``(False, False, False)`` -> el token se acepta hasta su ``exp``.
        """
        ...

    # --- Época de sesión (ADR-032 D5) ---
    async def session_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> SessionStatus:
        """``auth_status`` más la copia de la época del ``sub``, en el mismo round-trip.

        La usa ``get_current_claims``. fail-OPEN como ``auth_status``: si Redis cae,
        nada revocado y ``user_epoch=None`` (el access vale hasta su ``exp``).
        """
        ...

    async def raise_user_epoch(self, sub: str, epoch: int, *, ttl_seconds: int) -> EpochCopy | None:
        """Sube la copia de la época del ``sub`` a ``epoch`` si es mayor que la guardada.

        Devuelve la que había (``None`` si ninguna), para ``restore_user_epoch``.

        Falla **cerrado**: si Redis no responde, levanta ``TokenStoreUnavailableError``.
        Con una época igual a la guardada renueva el TTL. ``ttl_seconds <= 0`` levanta
        ``ValueError``: no escribir dejaría vivos los access viejos sin avisar.
        """
        ...

    async def restore_user_epoch(self, sub: str, epoch: int, previous: EpochCopy | None) -> None:
        """Repone la copia ``previous`` del ``sub`` solo si todavía vale ``epoch``.

        Compensación de un corte cuyo commit falló: sin esto la copia quedaría por delante
        de la base y la cuenta no podría entrar hasta que venza. Sin ``previous`` la borra.
        Best-effort (fail-open).
        """
        ...

    async def lower_user_epoch(self, sub: str, epoch: int) -> None:
        """Baja la copia del ``sub`` a ``epoch`` si es mayor, con la vida que le quedaba.

        ``epoch`` se lee de la fila con la fila bloqueada: si no, puede deshacer un corte en
        curso. Best-effort (fail-open).
        """
        ...

    # --- Ingreso con Google (ADR-032 D1) ---
    async def claim_google_token(self, jti: str, *, ttl_seconds: int) -> bool:
        """Marca como usado el ID token de Google con ese ``jti``. ``True`` si es el primer uso.

        ``SET NX EX`` atómico: de dos pedidos con el mismo token, uno solo recibe ``True``.
        Falla **cerrado**: si Redis no responde, levanta ``TokenStoreUnavailableError``.
        ``ttl_seconds <= 0`` levanta ``ValueError``: una marca que no se escribe dejaría
        reusar el token. La marca tiene que durar hasta ``exp + CLOCK_SKEW_SECONDS``
        (``app/core/google_id_token.py``), porque el verificador acepta el token hasta
        ese momento: con una TTL más corta, el token se podría reusar en ese margen.
        """
        ...

    # --- Borrado de cuenta con Google (ADR-032 D6) ---
    async def put_delete_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        """Guarda el desafío de borrado del usuario (reemplaza al anterior).

        Falla **cerrado**: sin Redis levanta ``TokenStoreUnavailableError``.
        ``ttl_seconds <= 0`` levanta ``ValueError``.
        """
        ...

    async def consume_delete_challenge(self, user_id: str, nonce: str) -> bool:
        """``True`` si ``nonce`` es el desafío vigente del usuario; lo borra en el mismo paso.

        Comparar y borrar es atómico: un desafío sirve una sola vez. Un ``nonce`` que no
        coincide no borra el vigente. Falla **cerrado**: sin Redis levanta
        ``TokenStoreUnavailableError``.
        """
        ...

    async def put_password_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        """Como ``put_delete_challenge``, para crear la contraseña de una cuenta de Google."""
        ...

    async def consume_password_challenge(self, user_id: str, nonce: str) -> bool:
        """Como ``consume_delete_challenge``, sobre el desafío de crear la contraseña."""
        ...

    # --- Recuperación de la contraseña (ADR-034) ---
    async def put_password_reset_code(
        self, user_id: str, code: str, *, ttl_seconds: int, requested_at_ms: int
    ) -> bool:
        """Guarda el código de recuperación del usuario: reemplaza al anterior y sus intentos.

        ``False``, sin guardarlo, si se pidió (``requested_at_ms``) antes del último
        ``drop_password_reset_code``. Se guarda solo el SHA-256 del código. Falla
        **cerrado**: sin Redis levanta ``TokenStoreUnavailableError``. ``ttl_seconds <= 0``
        levanta ``ValueError``.
        """
        ...

    async def consume_password_reset_code(
        self, user_id: str, code: str, *, max_attempts: int
    ) -> bool:
        """``True`` si ``code`` es el código vigente del usuario; lo borra en el mismo paso.

        Si no coincide, suma un intento y al llegar a ``max_attempts`` borra el código.
        Falla **cerrado**: sin Redis levanta ``TokenStoreUnavailableError``.
        """
        ...

    async def drop_password_reset_code(self, user_id: str) -> None:
        """Borra el código pendiente del usuario y descarta los que se pidieron hasta ahora.

        Lo llama todo lo que cambia la contraseña: uno pedido antes no puede pisar la nueva.
        Falla **cerrado**: sin Redis levanta ``TokenStoreUnavailableError``.
        """
        ...

    # --- Primitivas genéricas (rate-limit) ---
    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        """INCRBY atómico; setea TTL solo si la key nace. Devuelve el contador.

        ``amount`` (default 1) permite cargar varios "puntos" de presupuesto en una sola
        operación (p.ej. la amplificación de escrituras de un turno de chat con tools). El
        EXPIRE se setea SOLO cuando la key nace (el contador devuelto == ``amount``), igual
        que con el incr de a 1: la ventana fija no se renueva en cada carga. fail-open: 0
        (que ningún contador vivo vale) si Redis no respondió.
        """
        ...

    async def set_flag(self, key: str, *, ttl_seconds: int) -> None:
        """Setea una flag (valor ``"1"``) con TTL (no-op si ttl <= 0)."""
        ...

    async def has_flag(self, key: str) -> bool:
        """``True`` si la flag existe (y no expiró)."""
        ...

    async def claim_flag(self, key: str, *, ttl_seconds: int) -> bool:
        """Setea la flag solo si no existe (``SET NX EX``); ``True`` si la tomó este llamado.

        Es el "una sola vez" de los avisos (ADR-042): el aviso de un evento o el resumen
        de la mañana se reclaman antes de mandarse. Falla **cerrado**: sin Redis levanta
        ``TokenStoreUnavailableError`` y el caller no manda (mejor un aviso de menos que
        uno repetido cada minuto).
        """
        ...

    async def delete(self, *keys: str) -> None:
        """Borra una o más keys (idempotente)."""
        ...


def _blocklist_key(jti: str) -> str:
    return f"{_BLOCKLIST_PREFIX}{jti}"


def _family_key(sid: str) -> str:
    return f"{_FAMILY_REVOKED_PREFIX}{sid}"


def _grace_key(jti: str) -> str:
    return f"{_ROTATED_GRACE_PREFIX}{jti}"


def _user_key(sub: str) -> str:
    return f"{_USER_REVOKED_PREFIX}{sub}"


def _epoch_key(sub: str) -> str:
    return f"{_USER_EPOCH_PREFIX}{sub}"


def _google_jti_key(jti: str) -> str:
    digest = hashlib.sha256(jti.encode("utf-8")).hexdigest()
    return f"{_GOOGLE_JTI_PREFIX}{digest}"


def _delete_challenge_key(user_id: str) -> str:
    return f"{_DELETE_CHALLENGE_PREFIX}{user_id}"


def _password_challenge_key(user_id: str) -> str:
    return f"{_PASSWORD_CHALLENGE_PREFIX}{user_id}"


def _challenge_digest(nonce: str) -> str:
    return hashlib.sha256(nonce.encode("utf-8")).hexdigest()


def _password_reset_key(user_id: str) -> str:
    return f"{_PASSWORD_RESET_PREFIX}{user_id}"


def _password_reset_cut_key(user_id: str) -> str:
    return f"{_PASSWORD_RESET_CUT_PREFIX}{user_id}"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _require_positive_ttl(ttl_seconds: int) -> None:
    if ttl_seconds <= 0:
        msg = "ttl_seconds tiene que ser positivo"
        raise ValueError(msg)


def _parse_epoch(value: object) -> int | None:
    """La época guardada en Redis como entero; ``None`` si falta o no es un entero."""
    if value is None:
        return None
    try:
        raw = value.decode() if isinstance(value, bytes) else str(value)
        return int(raw)
    except (ValueError, UnicodeDecodeError):
        return None


def _report_degraded(op: str, exc: Exception, *, fail_closed: bool = False) -> None:
    """Reporta un fallo de Redis en el ``RedisTokenStore``: WARNING + Sentry rate-limitado.

    ``fail_closed`` marca las ops que, en vez de degradar, cortan el pedido
    (``raise_user_epoch``, ``claim_google_token``, ``put_delete_challenge``,
    ``consume_delete_challenge``, los de la contraseña): el aviso lo dice, para no
    leerlo como un fail-open inofensivo.

    Centraliza lo que cada ``except`` del ``RedisTokenStore`` hace al degradar
    (item 2 de #142): el ``logger.warning`` de siempre MÁS un
    ``sentry_sdk.capture_message`` para tener alerting del fail-open (un Redis
    caído debe ser visible, no silencioso). El Sentry está rate-limitado a 1
    evento cada ``_DEGRADED_ALERT_WINDOW_SECONDS`` POR nombre de op para no
    inundar el error tracking mientras Redis está caído; el gate usa
    ``time.monotonic()`` (NO Redis: es justo lo que falló).

    Regla #4: el mensaje contiene SOLO el nombre de la op + ``type(exc).__name__``
    — NUNCA el jti/key/DSN ni ``str(exc)``. Si no hay ``SENTRY_DSN``,
    ``capture_message`` es un no-op seguro (Sentry sin init no manda nada).
    """
    logger.warning("token_store.%s falló: %s", op, type(exc).__name__)
    now = time.monotonic()
    last = _last_degraded_alert.get(op)
    if last is not None and now - last < _DEGRADED_ALERT_WINDOW_SECONDS:
        return  # dentro de la ventana: no re-disparar el alert para esta op.
    _last_degraded_alert[op] = now
    mode = "fail-closed" if fail_closed else "fail-open"
    sentry_sdk.capture_message(
        f"token_store.{op} degradado ({mode}): {type(exc).__name__}",
        level="warning",
    )


class RedisTokenStore:
    """Impl de ``TokenStore`` sobre ``redis.asyncio.Redis`` (prod). fail-OPEN.

    No abre ni cierra conexiones: usa el cliente singleton de ``app.state.redis``
    construido en el lifespan. Cada método atrapa CUALQUIER excepción de Redis y
    degrada de forma segura (reads => valor seguro, writes => best-effort),
    logueando solo ``type(exc).__name__`` (regla #4).
    """

    def __init__(self, redis: Redis) -> None:
        self._redis = redis

    # --- Blocklist (delegan en las primitivas de flag) ---
    async def revoke(self, jti: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_blocklist_key(jti), ttl_seconds=ttl_seconds)

    async def revoke_if_absent(self, jti: str, *, ttl_seconds: int) -> bool:
        if ttl_seconds <= 0:
            # Token ya expirado: no hace falta blocklistear (la firma ya lo
            # rechaza). Devolvemos True para que el caller siga la rotación.
            return True
        try:
            # SET NX EX en un único round-trip (Redis 2.6+): setea SOLO si la key
            # no existía. ``res is True`` => ganamos la carrera (lo seteamos);
            # ``None`` => ya estaba revocado (otro lo seteó antes). Atómico, cierra
            # el TOCTOU del refresh.
            res = await self._redis.set(_blocklist_key(jti), "1", nx=True, ex=ttl_seconds)
            return res is True
        except Exception as exc:  # fail-open: Redis caído permite la rotación.
            _report_degraded("revoke_if_absent", exc)
            # fail-open: True => permitir la rotación (baseline pre-#63, sin
            # detección de reuse). Mejor degradar a "rota igual" que romper auth.
            return True

    async def is_revoked(self, jti: str) -> bool:
        return await self.has_flag(_blocklist_key(jti))

    # --- Familia (sid) + grace marker (item 1 de #142) ---
    async def revoke_family(self, sid: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_family_key(sid), ttl_seconds=ttl_seconds)

    async def is_family_revoked(self, sid: str) -> bool:
        return await self.has_flag(_family_key(sid))

    async def set_grace_marker(self, old_jti: str, successor_jti: str, *, ttl_seconds: int) -> None:
        if ttl_seconds <= 0:
            return  # ya expirado: no escribir basura.
        try:
            # Guarda el successor_jti como VALOR (no "1"): el retry benigno lo lee
            # para decidir idempotencia. best-effort (mismo patron que set_flag).
            await self._redis.set(_grace_key(old_jti), successor_jti, ex=ttl_seconds)
        except Exception as exc:  # best-effort: la write no rompe el endpoint.
            _report_degraded("set_grace_marker", exc)

    async def get_grace_marker(self, old_jti: str) -> str | None:
        try:
            val = await self._redis.get(_grace_key(old_jti))
        except Exception as exc:  # fail-open: si Redis cae, "no hay grace".
            _report_degraded("get_grace_marker", exc)
            return None
        if val is None:
            return None
        # redis-py puede devolver bytes (decode_responses=False) o str.
        return val.decode() if isinstance(val, bytes) else str(val)

    # --- Usuario (sub): borrado de cuenta ---
    async def revoke_user(self, sub: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_user_key(sub), ttl_seconds=ttl_seconds)

    async def auth_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> tuple[bool, bool, bool]:
        status = await self._read_status(jti, sid, sub, with_epoch=False, op="auth_status")
        return (status.jti_revoked, status.family_revoked, status.user_revoked)

    async def session_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> SessionStatus:
        return await self._read_status(jti, sid, sub, with_epoch=True, op="session_status")

    async def _read_status(
        self,
        jti: str | None,
        sid: str | None,
        sub: str | None,
        *,
        with_epoch: bool,
        op: str,
    ) -> SessionStatus:
        # Un solo MGET de las keys presentes (1 RTT en vez de 3 o 4). Trackeamos que
        # slot de la respuesta corresponde a cada componente (con menos keys
        # presentes, MGET devuelve una lista mas corta: no hay indice fijo).
        keys: list[str] = []
        jti_idx: int | None = None
        sid_idx: int | None = None
        sub_idx: int | None = None
        epoch_idx: int | None = None
        if jti is not None:
            jti_idx = len(keys)
            keys.append(_blocklist_key(jti))
        if sid is not None:
            sid_idx = len(keys)
            keys.append(_family_key(sid))
        if sub is not None:
            sub_idx = len(keys)
            keys.append(_user_key(sub))
            if with_epoch:
                epoch_idx = len(keys)
                keys.append(_epoch_key(sub))
        if not keys:
            return SessionStatus(False, False, False, None)
        try:
            vals = await self._redis.mget(keys)  # 1 RTT
        except Exception as exc:  # fail-open: Redis caido -> nada revocado.
            _report_degraded(op, exc)
            return SessionStatus(False, False, False, None)
        return SessionStatus(
            jti_revoked=jti_idx is not None and vals[jti_idx] is not None,
            family_revoked=sid_idx is not None and vals[sid_idx] is not None,
            user_revoked=sub_idx is not None and vals[sub_idx] is not None,
            user_epoch=_parse_epoch(vals[epoch_idx]) if epoch_idx is not None else None,
        )

    async def raise_user_epoch(self, sub: str, epoch: int, *, ttl_seconds: int) -> EpochCopy | None:
        _require_positive_ttl(ttl_seconds)
        try:
            before, ttl_ms = await self._redis.eval(
                _RAISE_EPOCH_LUA, 1, _epoch_key(sub), epoch, ttl_seconds
            )
        except Exception as exc:  # fail-CLOSED: el caller cancela el corte.
            _report_degraded("raise_user_epoch", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return EpochCopy(int(before), int(ttl_ms)) if int(before) >= 0 and int(ttl_ms) > 0 else None

    async def restore_user_epoch(self, sub: str, epoch: int, previous: EpochCopy | None) -> None:
        before, ttl_ms = previous or (0, 0)
        try:
            await self._redis.eval(_RESTORE_EPOCH_LUA, 1, _epoch_key(sub), epoch, before, ttl_ms)
        except Exception as exc:  # best-effort: la copia vence sola con su TTL.
            _report_degraded("restore_user_epoch", exc)

    async def lower_user_epoch(self, sub: str, epoch: int) -> None:
        try:
            await self._redis.eval(_LOWER_EPOCH_LUA, 1, _epoch_key(sub), epoch)
        except Exception as exc:  # best-effort: se reintenta en el próximo ingreso.
            _report_degraded("lower_user_epoch", exc)

    async def claim_google_token(self, jti: str, *, ttl_seconds: int) -> bool:
        _require_positive_ttl(ttl_seconds)
        try:
            res = await self._redis.set(_google_jti_key(jti), "1", nx=True, ex=ttl_seconds)
        except Exception as exc:  # fail-CLOSED: sin la marca, el token no se acepta.
            _report_degraded("claim_google_token", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return res is True

    async def put_delete_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        _require_positive_ttl(ttl_seconds)
        try:
            await self._redis.set(
                _delete_challenge_key(user_id), _challenge_digest(nonce), ex=ttl_seconds
            )
        except Exception as exc:  # fail-CLOSED: sin desafío no se puede confirmar.
            _report_degraded("put_delete_challenge", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc

    async def consume_delete_challenge(self, user_id: str, nonce: str) -> bool:
        try:
            res = await self._redis.eval(
                _DEL_IF_EQUALS_LUA, 1, _delete_challenge_key(user_id), _challenge_digest(nonce)
            )
        except Exception as exc:  # fail-CLOSED: sin poder consumirlo, no se borra.
            _report_degraded("consume_delete_challenge", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return int(res) == 1

    async def put_password_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        _require_positive_ttl(ttl_seconds)
        try:
            await self._redis.set(
                _password_challenge_key(user_id), _challenge_digest(nonce), ex=ttl_seconds
            )
        except Exception as exc:  # fail-CLOSED: sin desafío no se puede confirmar.
            _report_degraded("put_password_challenge", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc

    async def consume_password_challenge(self, user_id: str, nonce: str) -> bool:
        try:
            res = await self._redis.eval(
                _DEL_IF_EQUALS_LUA, 1, _password_challenge_key(user_id), _challenge_digest(nonce)
            )
        except Exception as exc:  # fail-CLOSED: sin poder consumirlo, no se crea.
            _report_degraded("consume_password_challenge", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return int(res) == 1

    async def put_password_reset_code(
        self, user_id: str, code: str, *, ttl_seconds: int, requested_at_ms: int
    ) -> bool:
        _require_positive_ttl(ttl_seconds)
        try:
            res = await self._redis.eval(
                _PUT_RESET_CODE_LUA,
                2,
                _password_reset_key(user_id),
                _password_reset_cut_key(user_id),
                _challenge_digest(code),
                ttl_seconds,
                requested_at_ms,
            )
        except Exception as exc:  # fail-CLOSED: sin guardarlo, el código no sirve.
            _report_degraded("put_password_reset_code", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return int(res) == 1

    async def consume_password_reset_code(
        self, user_id: str, code: str, *, max_attempts: int
    ) -> bool:
        try:
            res = await self._redis.eval(
                _CONSUME_RESET_CODE_LUA,
                1,
                _password_reset_key(user_id),
                _challenge_digest(code),
                max_attempts,
            )
        except Exception as exc:  # fail-CLOSED: sin poder consumirlo, no se acepta.
            _report_degraded("consume_password_reset_code", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return int(res) == 1

    async def drop_password_reset_code(self, user_id: str) -> None:
        try:
            await self._redis.eval(
                _CUT_RESET_CODES_LUA,
                2,
                _password_reset_key(user_id),
                _password_reset_cut_key(user_id),
                _now_ms(),
                PASSWORD_RESET_CUT_TTL_SECONDS,
            )
        except Exception as exc:  # fail-CLOSED: un código vivo después de unir la cuenta.
            _report_degraded("drop_password_reset_code", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc

    # --- Primitivas genéricas ---
    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        try:
            # INCRBY + EXPIRE atómico vía Lua (ver _INCR_WITH_TTL_LUA): el EXPIRE
            # corre solo cuando la key nace (contador == amount, fixed-window) y la key
            # SIEMPRE nace con TTL (no queda huérfana si el proceso muere entre INCRBY y
            # EXPIRE). ``amount`` carga varios puntos de presupuesto de una.
            count = await self._redis.eval(_INCR_WITH_TTL_LUA, 1, key, ttl_seconds, amount)
            return int(count)
        except Exception as exc:  # fail-open: cualquier fallo de Redis no rompe.
            _report_degraded("incr_with_ttl", exc)
            # fail-open: devolver 0 => el rate-limit lo trata como "sin freno"
            # (no cruza el threshold), volviendo al baseline pre-#63.
            return 0

    async def set_flag(self, key: str, *, ttl_seconds: int) -> None:
        if ttl_seconds <= 0:
            return  # ya expirado: no escribir basura.
        try:
            await self._redis.set(key, "1", ex=ttl_seconds)
        except Exception as exc:  # best-effort: la write no rompe el endpoint.
            _report_degraded("set_flag", exc)

    async def has_flag(self, key: str) -> bool:
        try:
            return bool(await self._redis.exists(key))
        except Exception as exc:  # fail-open: si Redis cae, "no bloqueado".
            _report_degraded("has_flag", exc)
            return False

    async def claim_flag(self, key: str, *, ttl_seconds: int) -> bool:
        _require_positive_ttl(ttl_seconds)
        try:
            res = await self._redis.set(key, "1", nx=True, ex=ttl_seconds)
        except Exception as exc:  # fail-CLOSED: sin la marca, no se manda el aviso.
            _report_degraded("claim_flag", exc, fail_closed=True)
            raise TokenStoreUnavailableError("token store no disponible") from exc
        return res is True

    async def delete(self, *keys: str) -> None:
        if not keys:
            return
        try:
            await self._redis.delete(*keys)
        except Exception as exc:  # best-effort.
            _report_degraded("delete", exc)


class InMemoryTokenStore:
    """Impl de ``TokenStore`` en memoria (tests). Sin red, sin ``fakeredis``.

    Modela TTL con un epoch de expiración por key. ``advance(seconds)`` simula el
    paso del tiempo (TTL) sin ``sleep`` real, para tests deterministas de
    expiración. ``_now`` es inyectable como hook de clock.
    """

    def __init__(self) -> None:
        self._flags: dict[str, float] = {}  # key -> expiry epoch
        self._counters: dict[str, int] = {}  # key -> contador
        self._counter_expiry: dict[str, float] = {}  # key -> expiry epoch
        # grace marker (item 1 de #142): guarda un VALOR (successor_jti), no solo
        # presencia. grace_key -> (successor_jti, expiry epoch).
        self._grace: dict[str, tuple[str, float]] = {}
        # Copia de la época de sesión (ADR-032 D5): epoch_key -> (época, expiry epoch).
        self._epochs: dict[str, tuple[int, float]] = {}
        # Desafíos del borrado (ADR-032 D6) y de crear la contraseña:
        # key -> (sha256 del nonce, expiry epoch).
        self._challenges: dict[str, tuple[str, float]] = {}
        # Código de recuperación (ADR-034): key -> [sha256 del código, intentos, expiry].
        self._reset_codes: dict[str, list[str | int | float]] = {}
        # Corte de los códigos: key -> (milisegundos Unix, expiry).
        self._reset_cuts: dict[str, tuple[int, float]] = {}
        self._offset: float = 0.0  # segundos avanzados artificialmente

    def _now(self) -> float:
        return time.monotonic() + self._offset

    def advance(self, seconds: float) -> None:
        """Avanza el reloj simulado ``seconds`` (para tests de expiración de TTL)."""
        self._offset += seconds

    def _purge_expired(self) -> None:
        now = self._now()
        for key in [k for k, exp in self._flags.items() if exp <= now]:
            del self._flags[key]
        for key in [k for k, exp in self._counter_expiry.items() if exp <= now]:
            self._counters.pop(key, None)
            del self._counter_expiry[key]
        for key in [k for k, (_succ, exp) in self._grace.items() if exp <= now]:
            del self._grace[key]
        for key in [k for k, (_epoch, exp) in self._epochs.items() if exp <= now]:
            del self._epochs[key]
        for key in [k for k, (_digest, exp) in self._challenges.items() if exp <= now]:
            del self._challenges[key]
        for key in [k for k, entry in self._reset_codes.items() if float(entry[2]) <= now]:
            del self._reset_codes[key]
        for key in [k for k, (_cut, exp) in self._reset_cuts.items() if exp <= now]:
            del self._reset_cuts[key]

    # --- Blocklist (delegan en las primitivas de flag) ---
    async def revoke(self, jti: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_blocklist_key(jti), ttl_seconds=ttl_seconds)

    async def revoke_if_absent(self, jti: str, *, ttl_seconds: int) -> bool:
        if ttl_seconds <= 0:
            return True  # token ya expirado: no escribir, dejar seguir la rotación.
        # Check-and-set atómico in-process (un solo await, sin yields en el medio):
        # si la blocklist key ya existe y no expiró -> ya estaba revocada -> False.
        self._purge_expired()
        key = _blocklist_key(jti)
        if key in self._flags:
            return False
        self._flags[key] = self._now() + ttl_seconds
        return True

    async def is_revoked(self, jti: str) -> bool:
        return await self.has_flag(_blocklist_key(jti))

    # --- Familia (sid) + grace marker (item 1 de #142) ---
    async def revoke_family(self, sid: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_family_key(sid), ttl_seconds=ttl_seconds)

    async def is_family_revoked(self, sid: str) -> bool:
        return await self.has_flag(_family_key(sid))

    async def set_grace_marker(self, old_jti: str, successor_jti: str, *, ttl_seconds: int) -> None:
        if ttl_seconds <= 0:
            return
        self._grace[_grace_key(old_jti)] = (successor_jti, self._now() + ttl_seconds)

    async def get_grace_marker(self, old_jti: str) -> str | None:
        self._purge_expired()
        entry = self._grace.get(_grace_key(old_jti))
        return entry[0] if entry is not None else None

    # --- Usuario (sub): borrado de cuenta ---
    async def revoke_user(self, sub: str, *, ttl_seconds: int) -> None:
        await self.set_flag(_user_key(sub), ttl_seconds=ttl_seconds)

    async def auth_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> tuple[bool, bool, bool]:
        # In-memory no tiene RTT que ahorrar: delega en sus propios checks.
        jti_revoked = jti is not None and await self.is_revoked(jti)
        family_revoked = sid is not None and await self.is_family_revoked(sid)
        user_revoked = sub is not None and await self.has_flag(_user_key(sub))
        return (jti_revoked, family_revoked, user_revoked)

    async def session_status(
        self, jti: str | None, sid: str | None, sub: str | None
    ) -> SessionStatus:
        jti_revoked, family_revoked, user_revoked = await self.auth_status(jti, sid, sub)
        user_epoch: int | None = None
        if sub is not None:
            self._purge_expired()
            entry = self._epochs.get(_epoch_key(sub))
            user_epoch = entry[0] if entry is not None else None
        return SessionStatus(jti_revoked, family_revoked, user_revoked, user_epoch)

    async def raise_user_epoch(self, sub: str, epoch: int, *, ttl_seconds: int) -> EpochCopy | None:
        _require_positive_ttl(ttl_seconds)
        self._purge_expired()
        key = _epoch_key(sub)
        current = self._epochs.get(key)
        if current is None or epoch >= current[0]:
            self._epochs[key] = (epoch, self._now() + ttl_seconds)
        if current is None:
            return None
        return EpochCopy(current[0], int((current[1] - self._now()) * 1000))

    async def restore_user_epoch(self, sub: str, epoch: int, previous: EpochCopy | None) -> None:
        self._purge_expired()
        key = _epoch_key(sub)
        current = self._epochs.get(key)
        if current is None or current[0] != epoch:
            return
        if previous is None:
            del self._epochs[key]
        else:
            self._epochs[key] = (previous.epoch, self._now() + previous.ttl_ms / 1000)

    async def lower_user_epoch(self, sub: str, epoch: int) -> None:
        self._purge_expired()
        key = _epoch_key(sub)
        current = self._epochs.get(key)
        if current is not None and current[0] > epoch:
            self._epochs[key] = (epoch, current[1])

    async def claim_google_token(self, jti: str, *, ttl_seconds: int) -> bool:
        _require_positive_ttl(ttl_seconds)
        self._purge_expired()
        key = _google_jti_key(jti)
        if key in self._flags:
            return False
        self._flags[key] = self._now() + ttl_seconds
        return True

    async def put_delete_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        self._put_challenge(_delete_challenge_key(user_id), nonce, ttl_seconds)

    async def consume_delete_challenge(self, user_id: str, nonce: str) -> bool:
        return self._consume_challenge(_delete_challenge_key(user_id), nonce)

    async def put_password_challenge(self, user_id: str, nonce: str, *, ttl_seconds: int) -> None:
        self._put_challenge(_password_challenge_key(user_id), nonce, ttl_seconds)

    async def consume_password_challenge(self, user_id: str, nonce: str) -> bool:
        return self._consume_challenge(_password_challenge_key(user_id), nonce)

    def _put_challenge(self, key: str, nonce: str, ttl_seconds: int) -> None:
        _require_positive_ttl(ttl_seconds)
        self._challenges[key] = (_challenge_digest(nonce), self._now() + ttl_seconds)

    def _consume_challenge(self, key: str, nonce: str) -> bool:
        self._purge_expired()
        current = self._challenges.get(key)
        if current is None or current[0] != _challenge_digest(nonce):
            return False
        del self._challenges[key]
        return True

    async def put_password_reset_code(
        self, user_id: str, code: str, *, ttl_seconds: int, requested_at_ms: int
    ) -> bool:
        _require_positive_ttl(ttl_seconds)
        self._purge_expired()
        cut = self._reset_cuts.get(_password_reset_cut_key(user_id))
        if cut is not None and requested_at_ms <= cut[0]:
            return False
        self._reset_codes[_password_reset_key(user_id)] = [
            _challenge_digest(code),
            0,
            self._now() + ttl_seconds,
        ]
        return True

    async def consume_password_reset_code(
        self, user_id: str, code: str, *, max_attempts: int
    ) -> bool:
        self._purge_expired()
        key = _password_reset_key(user_id)
        entry = self._reset_codes.get(key)
        if entry is None:
            return False
        if entry[0] == _challenge_digest(code):
            del self._reset_codes[key]
            return True
        entry[1] = int(entry[1]) + 1
        if int(entry[1]) >= max_attempts:
            del self._reset_codes[key]
        return False

    async def drop_password_reset_code(self, user_id: str) -> None:
        self._reset_codes.pop(_password_reset_key(user_id), None)
        self._reset_cuts[_password_reset_cut_key(user_id)] = (
            _now_ms(),
            self._now() + PASSWORD_RESET_CUT_TTL_SECONDS,
        )

    # --- Primitivas genéricas ---
    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        self._purge_expired()
        is_new = key not in self._counters
        self._counters[key] = self._counters.get(key, 0) + amount
        if is_new and ttl_seconds > 0:
            self._counter_expiry[key] = self._now() + ttl_seconds
        return self._counters[key]

    async def set_flag(self, key: str, *, ttl_seconds: int) -> None:
        if ttl_seconds <= 0:
            return
        self._flags[key] = self._now() + ttl_seconds

    async def has_flag(self, key: str) -> bool:
        self._purge_expired()
        return key in self._flags

    async def claim_flag(self, key: str, *, ttl_seconds: int) -> bool:
        _require_positive_ttl(ttl_seconds)
        self._purge_expired()
        if key in self._flags:
            return False
        self._flags[key] = self._now() + ttl_seconds
        return True

    async def delete(self, *keys: str) -> None:
        for key in keys:
            self._flags.pop(key, None)
            self._counters.pop(key, None)
            self._counter_expiry.pop(key, None)
            self._grace.pop(key, None)
            self._epochs.pop(key, None)
            self._challenges.pop(key, None)
            self._reset_codes.pop(key, None)
