"""``sign_in_with_google`` contra Postgres (INTEGRATION): entrar, unir y crear (ADR-032 D2).

Llama al service directo con el ``db_session`` del fixture (savepoint: los commits del
service quedan adentro de la transacción externa, que se revierte al final). Los datos de
prueba se commitean antes de llamar al service: un ``rollback`` del service (choque de
único) no tiene que llevarse la siembra. Todo con datos sintéticos.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.google_id_token import GoogleIdentity
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.enums import DevicePlatform
from app.models.device_token import DeviceToken
from app.models.user import User
from app.services.auth import (
    GOOGLE_ACCOUNT_CONFLICT,
    GOOGLE_LINK_REQUIRES_PASSWORD,
    GoogleSignIn,
    GoogleSignInConflictError,
    authenticate_user,
    sign_in_with_google,
)

pytestmark = pytest.mark.integration

_PASSWORD_HASH = "hash-de-relleno-no-credencial"


def _identity(
    email: str = "persona.sintetica@gmail.com", *, sub: str | None = None, hd: str | None = None
) -> GoogleIdentity:
    return GoogleIdentity(
        sub=sub or f"sub-{uuid.uuid4().hex}",
        email=email,
        hd=hd,
        jti=uuid.uuid4().hex,
        exp=2_000_000_000,
        nonce=None,
    )


async def _sign_in(
    session: AsyncSession,
    store: InMemoryTokenStore,
    identity: GoogleIdentity,
    *,
    admin_ids: tuple[str, ...] = (),
) -> GoogleSignIn:
    return await sign_in_with_google(
        session, store, identity, admin_ids=admin_ids, epoch_ttl_seconds=60
    )


async def _seed(session: AsyncSession, email: str, **fields: object) -> User:
    user = User(email=email, password_hash=_PASSWORD_HASH, is_ephemeral=False, **fields)
    session.add(user)
    await session.commit()
    return user


async def test_sin_cuenta_crea_una_sin_contrasena(db_session: AsyncSession) -> None:
    identity = _identity("Nueva.Persona@Gmail.com")

    result = await _sign_in(db_session, InMemoryTokenStore(), identity)

    assert result.created is True
    assert result.linked is False
    user = await db_session.get(User, result.user.id)
    assert user is not None
    assert user.email == "nueva.persona@gmail.com"
    assert user.google_sub == identity.sub
    assert user.password_hash is None
    assert user.session_epoch == 0
    assert user.has_google is True
    assert user.has_password is False


async def test_el_mismo_sub_vuelve_a_entrar(db_session: AsyncSession) -> None:
    identity = _identity("vuelve@gmail.com")
    store = InMemoryTokenStore()
    first = await _sign_in(db_session, store, identity)

    # Mismo sub con otro mail (lo cambió en Google): entra a la misma cuenta.
    again = await _sign_in(db_session, store, _identity("otro.mail@gmail.com", sub=identity.sub))

    assert again.user.id == first.user.id
    assert again.created is False
    assert again.linked is False
    assert again.user.email == "vuelve@gmail.com"


async def test_une_una_cuenta_de_gmail(db_session: AsyncSession) -> None:
    user = await _seed(db_session, "unir@gmail.com")
    db_session.add(DeviceToken(user_id=user.id, platform=DevicePlatform.WEB, token="tok-unir"))
    await db_session.commit()
    store = InMemoryTokenStore()
    # Un código de recuperación pendiente: unir la cuenta lo borra (ADR-034 D3).
    await store.put_password_reset_code(
        str(user.id), "ABCD2345", ttl_seconds=600, requested_at_ms=0
    )
    identity = _identity("UNIR@gmail.com")

    result = await _sign_in(db_session, store, identity)

    assert result.linked is True
    assert result.created is False
    assert result.user.id == user.id
    assert not await store.consume_password_reset_code(str(user.id), "ABCD2345", max_attempts=5)
    row = await db_session.get(User, user.id)
    assert row is not None
    assert row.google_sub == identity.sub
    assert row.password_hash is None
    assert row.session_epoch == 1
    assert (await store.session_status(None, None, str(user.id))).user_epoch == 1
    tokens = await db_session.scalar(
        select(func.count()).select_from(DeviceToken).where(DeviceToken.user_id == user.id)
    )
    assert tokens == 0
    # La contraseña vieja ya no entra.
    assert await authenticate_user(db_session, email="unir@gmail.com", password="x") is None


async def test_une_una_cuenta_de_workspace(db_session: AsyncSession) -> None:
    user = await _seed(db_session, "docente@escuela.edu.ar")

    result = await _sign_in(
        db_session, InMemoryTokenStore(), _identity("docente@escuela.edu.ar", hd="escuela.edu.ar")
    )

    assert result.linked is True
    assert result.user.id == user.id


async def test_mail_del_que_google_no_responde_no_se_une(db_session: AsyncSession) -> None:
    user = await _seed(db_session, "persona@proveedor.com.ar")

    with pytest.raises(GoogleSignInConflictError) as exc_info:
        await _sign_in(db_session, InMemoryTokenStore(), _identity("persona@proveedor.com.ar"))

    assert exc_info.value.code == GOOGLE_LINK_REQUIRES_PASSWORD
    await db_session.refresh(user)
    assert user.google_sub is None
    assert user.password_hash == _PASSWORD_HASH
    assert user.session_epoch == 0


async def test_mail_unido_a_otra_cuenta_de_google_409(db_session: AsyncSession) -> None:
    await _seed(db_session, "ya.unida@gmail.com", google_sub="sub-original")

    with pytest.raises(GoogleSignInConflictError) as exc_info:
        await _sign_in(db_session, InMemoryTokenStore(), _identity("ya.unida@gmail.com"))

    assert exc_info.value.code == GOOGLE_ACCOUNT_CONFLICT


async def test_un_admin_no_se_une(db_session: AsyncSession) -> None:
    admin = await _seed(db_session, "admin@gmail.com", is_admin=True)
    bootstrap = await _seed(db_session, "bootstrap@gmail.com")

    casos: tuple[tuple[str, tuple[str, ...]], ...] = (
        ("admin@gmail.com", ()),
        ("bootstrap@gmail.com", (str(bootstrap.id),)),
    )
    for email, admin_ids in casos:
        with pytest.raises(GoogleSignInConflictError) as exc_info:
            await _sign_in(db_session, InMemoryTokenStore(), _identity(email), admin_ids=admin_ids)
        assert exc_info.value.code == GOOGLE_LINK_REQUIRES_PASSWORD

    for row in (admin, bootstrap):
        await db_session.refresh(row)
        assert row.password_hash == _PASSWORD_HASH
        assert row.google_sub is None


async def test_choque_de_unico_al_unir_reintenta(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Otro pedido dejó el ``google_sub`` en otra cuenta justo después del paso 1.

    La primera búsqueda por ``google_sub`` se fuerza a no encontrar nada: el service intenta
    unir por mail, choca con el único de ``google_sub``, hace rollback y en el reintento
    entra a la cuenta que ya lo tiene. La cuenta del mail queda como estaba.
    """
    sub = f"sub-{uuid.uuid4().hex}"
    target = await _seed(db_session, "carrera@gmail.com")
    other = await _seed(db_session, "otra.carrera@gmail.com", google_sub=sub)
    target_id, other_id = target.id, other.id

    original = db_session.scalar
    calls = 0

    async def _scalar_que_llega_tarde(*args: object, **kwargs: object) -> object:
        nonlocal calls
        calls += 1
        if calls == 1:
            return None
        return await original(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(db_session, "scalar", _scalar_que_llega_tarde)

    identity = _identity("carrera@gmail.com", sub=sub)
    result = await _sign_in(db_session, InMemoryTokenStore(), identity)

    assert result.user.id == other_id
    assert result.linked is False
    assert result.created is False
    monkeypatch.undo()
    row = await db_session.get(User, target_id)
    assert row is not None
    await db_session.refresh(row)
    assert row.google_sub is None
    assert row.password_hash == _PASSWORD_HASH


class _StoreSinRedis(InMemoryTokenStore):
    async def raise_user_epoch(self, sub: str, epoch: int, *, ttl_seconds: int) -> None:
        raise TokenStoreUnavailableError("token store no disponible")


async def test_sin_redis_no_se_une(db_session: AsyncSession) -> None:
    """La época no se puede escribir: no se commitea nada y la cuenta queda como estaba."""
    user = await _seed(db_session, "sin.redis@gmail.com")
    # El rollback expira la instancia: leer ``user.id`` después haría IO fuera de await.
    user_id = user.id

    with pytest.raises(TokenStoreUnavailableError):
        await _sign_in(db_session, _StoreSinRedis(), _identity("sin.redis@gmail.com"))
    await db_session.rollback()

    row = await db_session.get(User, user_id)
    assert row is not None
    await db_session.refresh(row)
    assert row.google_sub is None
    assert row.password_hash == _PASSWORD_HASH
    assert row.session_epoch == 0
