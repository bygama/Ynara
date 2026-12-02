"""Service de autenticación: registro + verificación de credenciales.

Capa de dominio entre los endpoints (``app/api/v1/auth.py``) y la persistencia.
Encapsula el hashing (delegado en ``app/core/security.py``), la normalización de
email y las dos garantías de seguridad del módulo:

(1) Anti-enumeración en login. ``authenticate_user`` devuelve ``None`` sin
    distinguir "el email no existe" de "el password está mal": el endpoint
    traduce ambos al MISMO 401. NUNCA un 404.

(2) Timing-safe en login. Cuando el usuario no existe (o existe pero su
    ``password_hash`` es ``None`` — usuario efímero), igual se corre
    ``verify_password`` contra un hash dummy precomputado y se descarta el
    resultado. Sin esto, el camino "email inexistente" volvería notablemente más
    rápido (no hace bcrypt) y filtraría qué emails están registrados por timing.

Regla #4: ningún password ni hash se loguea, se devuelve ni se mete en una
excepción. Las excepciones de dominio (``EmailAlreadyRegisteredError``) son
señales sin payload sensible.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy.orm.util import identity_key

from app.core.security import hash_password, verify_password
from app.core.token_store import TokenStore
from app.models.user import User

# Hash dummy precomputado UNA vez a import-time (no por request): el password en
# claro es irrelevante, solo importa tener un hash bcrypt válido contra el que
# correr ``verify_password`` cuando el usuario no existe (timing-safe). El valor
# es de relleno, no una credencial real.
_DUMMY_HASH = hash_password("ynara-timing-safe-dummy")


class UserNotFoundError(Exception):
    """No hay fila en ``users`` para el id pedido (señal de dominio, sin payload)."""


class EmailAlreadyRegisteredError(Exception):
    """El email ya está registrado (señal de dominio para el 409 del endpoint).

    Se levanta tras un ``IntegrityError`` de ``uq_users_email`` (incluida la
    carrera de dos register simultáneos). El service hace ``rollback`` antes de
    levantarla: la sesión queda limpia para que el endpoint pueda responder.
    """


def _normalize_email(email: str) -> str:
    """Normaliza un email para comparación/almacenamiento: trim + lower.

    IDÉNTICA en register y login: si difirieran, un usuario registrado como
    ``A@X.com`` no podría loguearse con ``a@x.com`` (o peor, se permitiría un
    duplicado que la unique constraint sí colapsaría, dando un 500 en vez del
    409 esperado).
    """
    return email.strip().lower()


async def register_user(
    session: AsyncSession,
    *,
    email: str,
    password: str,
    display_name: str | None,
    password_hash: str | None = None,
) -> User:
    """Crea un usuario con email + password hasheado. NO commitea (lo hace el endpoint).

    Patrón transaccional espejado de ``chat.py``: ``add`` -> ``flush`` (asigna el
    ``id`` y dispara la unique constraint) -> ``refresh`` (puebla los
    server-defaults: ``id`` / ``created_at`` / ``updated_at``). El commit es
    responsabilidad del endpoint.

    Ante un ``IntegrityError`` (violación de ``uq_users_email``, incluida la
    carrera de dos register simultáneos sobre el mismo email) hace ``rollback``
    de la sesión y levanta ``EmailAlreadyRegisteredError``. El ``rollback`` es
    crítico: ``get_db`` NO rollbackea ante una ``HTTPException``, así que sin él
    la sesión quedaría en estado ``PendingRollback`` y el commit del endpoint
    explotaría.

    Args:
        session: sesión async; se le hace flush/refresh pero NO commit.
        email: email en crudo del wire; se normaliza acá.
        password: password en claro; se hashea acá (nunca se persiste el claro).
        display_name: nombre opcional (ya validado por el schema, <=40 chars).
        password_hash: hash bcrypt ya calculado de ``password``. Lo pasa el register
            cuando exige invitación, para hashear ANTES de consumir el código:
            así el lock de la fila del código no espera al bcrypt. Sin él, se hashea acá.

    Returns:
        El ``User`` recién creado, con ``id`` y timestamps poblados.

    Raises:
        EmailAlreadyRegisteredError: si el email ya estaba registrado.
    """
    user = User(
        email=_normalize_email(email),
        password_hash=password_hash if password_hash is not None else hash_password(password),
        display_name=display_name,
        is_ephemeral=False,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        # Email duplicado (uq_users_email) o carrera de dos register. Rollback
        # ANTES de señalizar: deja la sesión usable para el endpoint (get_db no
        # rollbackea ante HTTPException).
        await session.rollback()
        raise EmailAlreadyRegisteredError from exc
    # Poblar server-defaults (id / created_at / updated_at) sin commitear.
    await session.refresh(user)
    return user


async def authenticate_user(
    session: AsyncSession,
    *,
    email: str,
    password: str,
) -> User | None:
    """Verifica credenciales. Devuelve el ``User`` si son válidas, si no ``None``.

    Read-only: NO commitea. La normalización del email es IDÉNTICA a la de
    ``register_user``.

    Anti-enumeración + timing-safe: cuando el usuario no existe O existe pero su
    ``password_hash`` es ``None`` (usuario efímero), se corre igual
    ``verify_password`` contra ``_DUMMY_HASH`` y se descarta el resultado, para
    que el costo en tiempo sea equivalente al del camino con password válido. En
    todos los casos de fallo se devuelve ``None`` sin distinguir el motivo; el
    endpoint traduce ese ``None`` a un 401 uniforme.

    Returns:
        El ``User`` si email + password coinciden; ``None`` en cualquier fallo
        (email inexistente, sin hash, o password incorrecto).
    """
    normalized = _normalize_email(email)
    user = await session.scalar(select(User).where(User.email == normalized))

    if user is None or user.password_hash is None:
        # Correr y DESCARTAR: equipara el tiempo con el camino "usuario válido"
        # (bcrypt domina el costo); sin esto, el email inexistente respondería
        # más rápido y filtraría qué emails están registrados.
        verify_password(password, _DUMMY_HASH)
        return None

    if not verify_password(password, user.password_hash):
        return None

    return user


async def bump_session_epoch(
    session: AsyncSession, store: TokenStore, user_id: UUID, *, ttl_seconds: int
) -> int:
    """Sube la época de sesión, corta todas las sesiones y **commitea** (ADR-032 D5).

    Contrato: va **al final** del cambio que corta las sesiones (unir la cuenta con Google o
    restablecer la contraseña). El caller deja todo su cambio en la sesión y flusheado (un
    choque de único tiene que saltar antes de llegar acá), y esta función commitea todo
    junto. En este orden:

    1. ``UPDATE users SET session_epoch = session_epoch + 1 ... RETURNING``: atómico en la
       base, dos cortes concurrentes no pisan el mismo número. Si el ``User`` está cargado
       en la sesión, se le pone la época que devolvió la base (``set_committed_value``):
       la sincronización del ORM la calcularía en memoria (la cargada + 1) y quedaría mal
       si otro corte la subió entre medio.
    2. Sube la copia en Redis (``raise_user_epoch``) para que ``get_current_claims``
       rechace los access viejos sin leer la base. Falla cerrado: si Redis no responde,
       levanta ``TokenStoreUnavailableError`` sin commitear y el caller hace rollback (503).
    3. Commit. Si falla, se deshace la copia (``drop_user_epoch``, solo si todavía vale esta
       época) y se re-levanta: sin eso la copia quedaría por delante de la base y ningún
       access nuevo de la cuenta valdría hasta que venza (hasta ``ttl_seconds``). Si la
       compensación tampoco llega a Redis, ese es el costo, y es un caso doble raro.

    Raises:
        UserNotFoundError: no hay fila para ``user_id`` (no se tocó Redis).
        TokenStoreUnavailableError: Redis no respondió (no se commiteó).

    Returns:
        La época nueva.
    """
    epoch = await session.scalar(
        update(User)
        .where(User.id == user_id)
        .values(session_epoch=User.session_epoch + 1)
        .returning(User.session_epoch)
        .execution_options(synchronize_session=False)
    )
    if epoch is None:
        raise UserNotFoundError
    loaded = session.identity_map.get(identity_key(User, user_id))
    if isinstance(loaded, User):
        set_committed_value(loaded, "session_epoch", epoch)
    await store.raise_user_epoch(str(user_id), epoch, ttl_seconds=ttl_seconds)
    try:
        await session.commit()
    except Exception:
        await store.drop_user_epoch(str(user_id), epoch)
        raise
    return epoch
