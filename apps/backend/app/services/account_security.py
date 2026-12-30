"""Contraseña y sesiones de la cuenta propia, con la sesión iniciada.

Tres cambios que terminan igual: guardan lo suyo y cortan todas las sesiones con la época
(``bump_session_epoch``, ADR-032 D5). La época corta también la sesión que lo pide, así que
el endpoint devuelve tokens nuevos para ella.

Carrera: cada cambio toma la fila de ``users`` con lock y compara la época del access con la
de la fila. Dos cambios a la vez se ordenan, y el segundo encuentra la época subida por el
primero: no pasa (``StaleSessionError``), aunque Redis no haya avisado.

Los dispositivos con avisos se dan de baja junto con las sesiones: si no, un teléfono
perdido seguiría recibiendo el contenido de los avisos. Se borra también el de quien lo pide:
el servidor no sabe cuál es, y pedir su token de push acá sería mandar una credencial más. La
pantalla lo vuelve a dar de alta después de que esto sale bien.

Regla #4: ni las contraseñas ni el mail van a logs ni a excepciones.
"""

from __future__ import annotations

import asyncio
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password, verify_password
from app.core.token_store import TokenStore
from app.models.device_token import DeviceToken
from app.models.user import User
from app.schemas.auth import password_includes_email
from app.services.auth import bump_session_epoch, log_security_event


class StaleSessionError(Exception):
    """La sesión que pide el cambio ya no vale: otra la cortó, o la cuenta no existe (401)."""


class PasswordNotConfirmedError(Exception):
    """La contraseña actual no coincide, o la cuenta no está como se la confirmó (403)."""


class PasswordIncludesEmailError(Exception):
    """La contraseña nueva incluye el mail de la cuenta (422)."""


async def change_password(
    session: AsyncSession,
    store: TokenStore,
    *,
    user_id: UUID,
    epoch: int,
    current_password: str,
    new_password: str,
    epoch_ttl_seconds: int,
) -> User:
    """Cambia la contraseña y corta las sesiones. **Commitea.** Devuelve la cuenta.

    Una cuenta sin contraseña da el mismo ``PasswordNotConfirmedError`` que una incorrecta.

    Raises:
        StaleSessionError, PasswordNotConfirmedError, PasswordIncludesEmailError.
        TokenStoreUnavailableError: Redis no respondió (no se commiteó).
    """
    user = await _lock_account(session, user_id, epoch)
    if user.password_hash is None or not await asyncio.to_thread(
        verify_password, current_password, user.password_hash
    ):
        raise PasswordNotConfirmedError
    await _save_password(session, store, user, new_password, epoch_ttl_seconds)
    log_security_event("password_changed", user_id)
    return user


async def set_first_password(
    session: AsyncSession,
    store: TokenStore,
    *,
    user_id: UUID,
    epoch: int,
    google_sub: str,
    new_password: str,
    epoch_ttl_seconds: int,
) -> User:
    """Crea la contraseña de una cuenta de Google ya confirmada. **Commitea.**

    La confirmación con Google va antes y sin lock (puede salir a la red), así que acá se
    vuelve a mirar que la cuenta siga sin contraseña y unida a ``google_sub``. La cuenta
    sigue unida a Google: después se entra de las dos formas.

    Raises: los mismos que ``change_password``.
    """
    user = await _lock_account(session, user_id, epoch)
    if user.password_hash is not None or user.google_sub != google_sub:
        raise PasswordNotConfirmedError
    await _save_password(session, store, user, new_password, epoch_ttl_seconds)
    log_security_event("password_set", user_id)
    return user


async def revoke_other_sessions(
    session: AsyncSession,
    store: TokenStore,
    *,
    user_id: UUID,
    epoch: int,
    epoch_ttl_seconds: int,
) -> User:
    """Corta las sesiones de la cuenta. **Commitea.** Devuelve la cuenta.

    Raises:
        StaleSessionError.
        TokenStoreUnavailableError: Redis no respondió (no se commiteó).
    """
    user = await _lock_account(session, user_id, epoch)
    await _cut_sessions(session, store, user, epoch_ttl_seconds)
    log_security_event("sessions_cut", user_id)
    return user


async def _lock_account(session: AsyncSession, user_id: UUID, epoch: int) -> User:
    """La fila con lock, si la sesión que pide el cambio (``epoch``) todavía vale.

    ``key_share``: no frena los INSERT con FK a ``users`` de otros pedidos (mismo motivo que
    ``PATCH /v1/users/me``). ``populate_existing``: lo que vale es lo que dejó el anterior.
    """
    user = await session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    if user is None or (user.session_epoch or 0) != epoch:
        raise StaleSessionError
    return user


async def _save_password(
    session: AsyncSession, store: TokenStore, user: User, new_password: str, epoch_ttl_seconds: int
) -> None:
    if user.email and password_includes_email(new_password, user.email):
        raise PasswordIncludesEmailError
    user.password_hash = await asyncio.to_thread(hash_password, new_password)
    # Un código de recuperación pedido antes no puede pisar la contraseña nueva.
    await store.drop_password_reset_code(str(user.id))
    await _cut_sessions(session, store, user, epoch_ttl_seconds)


async def _cut_sessions(
    session: AsyncSession, store: TokenStore, user: User, epoch_ttl_seconds: int
) -> None:
    await session.execute(delete(DeviceToken).where(DeviceToken.user_id == user.id))
    await session.flush()
    await bump_session_epoch(session, store, user.id, ttl_seconds=epoch_ttl_seconds)
