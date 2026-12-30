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

Además, el ingreso con Google (``sign_in_with_google``, ADR-032 D2): entra, une una cuenta
de mail y contraseña o crea una cuenta nueva, a partir de una identidad que ya verificó
``app/core/google_id_token.py``.

Regla #4: ningún password ni hash se loguea, se devuelve ni se mete en una
excepción. Las excepciones de dominio (``EmailAlreadyRegisteredError``) son
señales sin payload sensible.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Collection
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy.orm.util import identity_key

from app.core.google_id_token import GoogleIdentity
from app.core.security import hash_password, verify_password
from app.core.token_store import EpochCopy, TokenStore
from app.models.device_token import DeviceToken
from app.models.user import User

logger = logging.getLogger(__name__)

# Cuánto se espera la fila para comparar la copia de la época con la base.
_EPOCH_RECHECK_SECONDS = 5.0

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


def normalize_email(email: str) -> str:
    """La normalización del register y el login, para otros services (``password_reset``)."""
    return _normalize_email(email)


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
    if password_hash is None:
        # bcrypt es caro y bloquea: fuera del event loop, como en ``_invites.py``.
        password_hash = await asyncio.to_thread(hash_password, password)
    user = User(
        email=_normalize_email(email),
        password_hash=password_hash,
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
        # más rápido y filtraría qué emails están registrados. Fuera del event loop,
        # igual que el camino válido: bcrypt ocupa el hilo un buen rato.
        await asyncio.to_thread(verify_password, password, _DUMMY_HASH)
        return None

    if not await asyncio.to_thread(verify_password, password, user.password_hash):
        return None

    return user


def log_security_event(
    event: Literal[
        "password_changed", "password_set", "password_reset", "sessions_cut", "google_linked"
    ],
    user_id: UUID,
) -> None:
    """Deja en el log que la cuenta cambió cómo se entra o cortó sesiones: tipo e id opaco."""
    logger.info("security_event: type=%s user_id=%s", event, user_id)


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
    3. Commit. Si falla, se repone la copia que había (``_undo_epoch_copy``) y se re-levanta:
       sin eso la copia quedaría por delante de la base y ningún access nuevo de la cuenta
       valdría hasta que venza (hasta ``ttl_seconds``).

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
    previous = await store.raise_user_epoch(str(user_id), epoch, ttl_seconds=ttl_seconds)
    try:
        await session.commit()
    except Exception:
        await _undo_epoch_copy(session, store, user_id, epoch, previous)
        raise
    return epoch


async def _undo_epoch_copy(
    session: AsyncSession,
    store: TokenStore,
    user_id: UUID,
    epoch: int,
    previous: EpochCopy | None,
) -> None:
    """Repone la copia anterior de la época, solo si el commit que falló no entró de verdad.

    Un commit puede entrar y perderse la respuesta: por eso se relee la época de la base, con
    la fila bloqueada para esperar a un commit todavía en curso y para que otro corte no se
    meta antes de reponer. Si no se puede saber, la copia queda alta, que no revive ningún
    token cortado; la corrige ``heal_epoch_copy`` cuando la persona vuelve a entrar.
    """
    try:
        async with asyncio.timeout(_EPOCH_RECHECK_SECONDS):
            await session.rollback()
            current = await session.scalar(
                select(User.session_epoch).where(User.id == user_id).with_for_update(key_share=True)
            )
            if current is not None and current < epoch:
                await store.restore_user_epoch(str(user_id), epoch, previous)
            await session.rollback()
    except Exception as exc:
        logger.error(
            "bump_session_epoch: no se pudo confirmar el corte: %s user_id=%s",
            type(exc).__name__,
            user_id,
        )


async def heal_epoch_copy(
    session: AsyncSession, store: TokenStore, user_id: UUID, *, epoch: int
) -> None:
    """Baja la copia de la época si quedó por delante de la fila (un corte que no entró).

    Sin esto, los tokens nuevos dan 401 hasta que la copia venza. ``epoch`` es la que ya se leyó
    de la fila: solo sirve para no bloquearla en cada ingreso. La que vale se relee con la fila
    bloqueada, que espera a un corte en curso: si entra, la copia no baja. Best-effort, y termina
    con ``rollback``: los objetos de la sesión quedan vencidos.
    """
    copy = (await store.session_status(None, None, str(user_id))).user_epoch
    if copy is None or copy <= epoch:
        return
    try:
        async with asyncio.timeout(_EPOCH_RECHECK_SECONDS):
            current = await session.scalar(
                select(User.session_epoch).where(User.id == user_id).with_for_update(key_share=True)
            )
            if current is not None:
                await store.lower_user_epoch(str(user_id), current)
            await session.rollback()
    except Exception as exc:
        logger.error(
            "heal_epoch_copy: no se pudo corregir la copia: %s user_id=%s",
            type(exc).__name__,
            user_id,
        )


# ---------------------------------------------------------------------------
# Ingreso con Google (ADR-032 D2)
# ---------------------------------------------------------------------------

# Dominios de mail de los que Google responde siempre (los suyos).
_GOOGLE_MAIL_DOMAINS = frozenset({"gmail.com", "googlemail.com"})
# Vueltas ante un choque de único entre dos primeros ingresos simultáneos.
_GOOGLE_SIGN_IN_ATTEMPTS = 3

# Códigos del 409 (``detail.code``): los lee la web.
# S105: es un código de error, no una credencial.
GOOGLE_LINK_REQUIRES_PASSWORD = "google_link_requires_password"  # noqa: S105
GOOGLE_ACCOUNT_CONFLICT = "google_account_conflict"


class GoogleSignInConflictError(Exception):
    """El ingreso con Google no puede entrar ni unir la cuenta del mail (409).

    ``code`` es ``google_link_requires_password`` (la cuenta del mail entra con contraseña:
    Google no responde por ese mail, o es de un admin) o ``google_account_conflict`` (el
    mail ya está unido a otra cuenta de Google).
    """

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class GoogleSignInRaceError(Exception):
    """Los choques de único no se resolvieron en ``_GOOGLE_SIGN_IN_ATTEMPTS`` vueltas."""


@dataclass(frozen=True, slots=True)
class GoogleSignIn:
    """Resultado del ingreso con Google: la cuenta y si se unió o se creó recién."""

    user: User
    linked: bool
    created: bool


def google_vouches_for_email(identity: GoogleIdentity) -> bool:
    """``True`` si Google responde por el mail del token (ADR-032 D2).

    Responde por los mails de Gmail y por los de una cuenta de Google Workspace (el token
    trae ``hd``). El verificador ya exigió ``email_verified``. Para cualquier otro mail,
    Google puede decir que está verificado aunque ya no sea de esa persona.
    """
    domain = identity.email.rsplit("@", 1)[-1].strip().lower()
    return domain in _GOOGLE_MAIL_DOMAINS or identity.hd is not None


async def sign_in_with_google(
    session: AsyncSession,
    store: TokenStore,
    identity: GoogleIdentity,
    *,
    admin_ids: Collection[str],
    epoch_ttl_seconds: int,
) -> GoogleSignIn:
    """Entra, une o crea la cuenta de una identidad de Google ya verificada. **Commitea.**

    En este orden (ADR-032 D2):

    1. Hay una cuenta con ese ``google_sub``: entra (no escribe nada).
    2. Hay una cuenta con ese mail (normalizado como en el register), leída con
       ``FOR UPDATE`` para ordenar dos uniones simultáneas:

       - ya tiene este ``google_sub`` (la unió otro pedido mientras este esperaba): entra;
       - ya tiene otro ``google_sub`` -> ``GoogleSignInConflictError``
         (``google_account_conflict``);
       - es admin (``is_admin`` o ``admin_ids``), o Google no responde por el mail ->
         ``GoogleSignInConflictError`` (``google_link_requires_password``);
       - si no, se unen: se guarda el ``google_sub``, se anula la contraseña, se borran
         los ``device_tokens`` y se sube la época de sesión, que corta todas las sesiones
         anteriores y commitea todo junto (``bump_session_epoch``).

    3. No hay ninguna: se crea la cuenta con el mail y el ``google_sub``, sin contraseña.

    Si dos primeros ingresos chocan con el único de ``email`` o de ``google_sub``, se hace
    rollback y se vuelve a resolver desde el paso 1.

    Al unir también se borra el código de recuperación pendiente (ADR-034): la cuenta ya no
    tiene contraseña que restablecer.

    Raises:
        GoogleSignInConflictError: el 409 de los casos del paso 2.
        TokenStoreUnavailableError: Redis no respondió al cortar las sesiones (no se unió).
        GoogleSignInRaceError: los choques de único no se resolvieron.
    """
    email = _normalize_email(identity.email)
    for _ in range(_GOOGLE_SIGN_IN_ATTEMPTS):
        user = await session.scalar(select(User).where(User.google_sub == identity.sub))
        if user is not None:
            return GoogleSignIn(user=user, linked=False, created=False)

        # FOR UPDATE: dos uniones simultáneas de la misma cuenta se ordenan, y la segunda
        # lee el ``google_sub`` que dejó la primera (populate_existing: la fila fresca,
        # no la del identity map).
        user = await session.scalar(
            select(User)
            .where(User.email == email)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if user is None:
            created = User(
                email=email,
                google_sub=identity.sub,
                password_hash=None,
                display_name=None,
                is_ephemeral=False,
            )
            session.add(created)
            try:
                await session.flush()
            except IntegrityError:
                await session.rollback()
                continue
            await session.refresh(created)
            await session.commit()
            return GoogleSignIn(user=created, linked=False, created=True)

        if user.google_sub == identity.sub:
            # La unió otro pedido de la misma persona mientras este esperaba el lock.
            await session.commit()
            return GoogleSignIn(user=user, linked=False, created=False)
        if user.google_sub is not None:
            raise GoogleSignInConflictError(GOOGLE_ACCOUNT_CONFLICT)
        if user.is_admin or str(user.id) in admin_ids:
            # Un admin entra al panel solo con contraseña: unirlo lo dejaría afuera.
            raise GoogleSignInConflictError(GOOGLE_LINK_REQUIRES_PASSWORD)
        if not google_vouches_for_email(identity):
            raise GoogleSignInConflictError(GOOGLE_LINK_REQUIRES_PASSWORD)

        user_id = user.id
        user.google_sub = identity.sub
        user.password_hash = None
        try:
            # El ``execute`` hace autoflush del UPDATE de ``users``: el choque de único sale
            # de acá, así que va adentro del ``try``.
            await session.execute(delete(DeviceToken).where(DeviceToken.user_id == user_id))
            await session.flush()
        except IntegrityError:
            await session.rollback()
            continue
        await store.drop_password_reset_code(str(user_id))
        await bump_session_epoch(session, store, user_id, ttl_seconds=epoch_ttl_seconds)
        log_security_event("google_linked", user_id)
        return GoogleSignIn(user=user, linked=True, created=False)
    raise GoogleSignInRaceError
