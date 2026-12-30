"""Época de sesión (ADR-032 D5) sin DB (UNIT): login, refresh, access y el corte.

- ``/auth/token`` emite los dos tokens con ``sep`` = ``users.session_epoch``.
- ``/auth/refresh`` compara el ``sep`` contra la fila (rama 0-ter): una época distinta da
  el 401 uniforme sin consumir el ``jti`` viejo; la misma época rota con la de la fila.
- ``get_current_claims`` rechaza un access con ``sep`` menor que la copia en Redis.
- ``bump_session_epoch`` sube la época en la base y la copia, y falla cerrado sin Redis.

Todo con datos sintéticos.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi import HTTPException
from httpx import ASGITransport
from sqlalchemy.dialects import postgresql

from app.core.deps import UNAUTHORIZED_DETAIL, get_current_claims, get_db, get_token_store
from app.core.security import (
    SEP_CLAIM,
    SID_CLAIM,
    create_access_token,
    create_refresh_token,
    verify_token,
)
from app.core.token_store import (
    InMemoryTokenStore,
    RedisTokenStore,
    TokenStoreUnavailableError,
)
from app.main import app
from app.models.user import User
from app.services.auth import UserNotFoundError, bump_session_epoch


class _BoomRedisClient:
    """Redis que explota en toda llamada (Redis caído)."""

    async def eval(self, *a: object, **k: object) -> int:
        raise RuntimeError("redis down")

    async def mget(self, *a: object) -> list[object]:
        raise RuntimeError("redis down")


def _db_with_user(user: User | None) -> MagicMock:
    db = MagicMock()
    db.get = AsyncMock(return_value=user)
    return db


async def _post(
    db: MagicMock, store: InMemoryTokenStore, url: str, body: dict[str, str]
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(url, json=body)
    finally:
        app.dependency_overrides.clear()


# ---------- login ----------


@pytest.mark.asyncio
async def test_login_emite_la_epoca_de_la_fila(monkeypatch: pytest.MonkeyPatch) -> None:
    user = User(id=uuid.uuid4(), session_epoch=4)
    monkeypatch.setattr("app.api.v1.auth.authenticate_user", AsyncMock(return_value=user))

    resp = await _post(
        _db_with_user(None),
        InMemoryTokenStore(),
        "/v1/auth/token",
        {"email": "epoca@example.com", "password": "clave-sintetica-123"},
    )

    assert resp.status_code == 200
    body = resp.json()
    access = verify_token(body["access_token"], expected_type="access")
    refresh = verify_token(body["refresh_token"], expected_type="refresh")
    assert access[SEP_CLAIM] == 4
    assert refresh[SEP_CLAIM] == 4
    assert access[SID_CLAIM] == refresh[SID_CLAIM]


# ---------- refresh ----------


@pytest.mark.asyncio
async def test_refresh_de_una_epoca_vieja_401_sin_consumir_el_jti() -> None:
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 1})
    old_jti = verify_token(token, expected_type="refresh")["jti"]
    store = InMemoryTokenStore()

    resp = await _post(
        _db_with_user(User(id=user_id, session_epoch=2)),
        store,
        "/v1/auth/refresh",
        {"refresh_token": token},
    )

    assert resp.status_code == 401
    assert resp.json() == {"detail": UNAUTHORIZED_DETAIL}
    assert "access_token" not in resp.text
    assert await store.is_revoked(old_jti) is False


@pytest.mark.asyncio
async def test_refresh_de_una_epoca_mayor_que_la_fila_401() -> None:
    """La comparación del refresh es por igualdad: una época que la base no tiene no rota."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 5})

    resp = await _post(
        _db_with_user(User(id=user_id, session_epoch=2)),
        InMemoryTokenStore(),
        "/v1/auth/refresh",
        {"refresh_token": token},
    )

    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_reintento_dentro_del_grace_despues_del_corte_401() -> None:
    """Un reintento benigno (rama 2) de un refresh rotado antes del corte no revive nada."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 0})
    store = InMemoryTokenStore()

    first = await _post(
        _db_with_user(User(id=user_id, session_epoch=0)),
        store,
        "/v1/auth/refresh",
        {"refresh_token": token},
    )
    assert first.status_code == 200
    # Se corta la sesión (la época sube) y el cliente reenvía el MISMO refresh dentro del
    # grace: la rama 0-ter lo frena antes de llegar a la rama 2.
    retry = await _post(
        _db_with_user(User(id=user_id, session_epoch=1)),
        store,
        "/v1/auth/refresh",
        {"refresh_token": token},
    )
    assert retry.status_code == 401
    assert "access_token" not in retry.text


@pytest.mark.asyncio
async def test_refresh_corta_aunque_redis_este_caido() -> None:
    """La rama 0-ter compara contra la base: sin Redis, la época vieja igual no rota."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 0})

    resp = await _post(
        _db_with_user(User(id=user_id, session_epoch=1)),
        RedisTokenStore(_BoomRedisClient()),  # type: ignore[arg-type]
        "/v1/auth/refresh",
        {"refresh_token": token},
    )

    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_refresh_de_la_misma_epoca_rota_con_la_de_la_fila() -> None:
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 3})

    resp = await _post(
        _db_with_user(User(id=user_id, session_epoch=3)),
        InMemoryTokenStore(),
        "/v1/auth/refresh",
        {"refresh_token": token},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert verify_token(body["access_token"], expected_type="access")[SEP_CLAIM] == 3
    assert verify_token(body["refresh_token"], expected_type="refresh")[SEP_CLAIM] == 3


@pytest.mark.asyncio
async def test_refresh_sin_claim_y_epoca_cero_rota() -> None:
    """Compat: un refresh emitido antes de ADR-032 (sin ``sep``) vale como época 0."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})

    resp = await _post(
        _db_with_user(User(id=user_id, session_epoch=0)),
        InMemoryTokenStore(),
        "/v1/auth/refresh",
        {"refresh_token": token},
    )

    assert resp.status_code == 200
    assert verify_token(resp.json()["access_token"], expected_type="access")[SEP_CLAIM] == 0


# ---------- access ----------


@pytest.mark.asyncio
async def test_access_de_una_epoca_vieja_401() -> None:
    sub = str(uuid.uuid4())
    store = InMemoryTokenStore()
    await store.raise_user_epoch(sub, 2, ttl_seconds=60)
    viejo = create_access_token(sub, {SEP_CLAIM: 1})
    sin_claim = create_access_token(sub)

    for token in (viejo, sin_claim):
        with pytest.raises(HTTPException) as exc_info:
            await get_current_claims(token, store)
        assert exc_info.value.status_code == 401
        assert exc_info.value.detail == UNAUTHORIZED_DETAIL


@pytest.mark.asyncio
async def test_access_de_una_epoca_mayor_que_la_copia_vale() -> None:
    """La copia puede ir atrasada (venció o se compensó): solo corta lo que es menor."""
    sub = str(uuid.uuid4())
    store = InMemoryTokenStore()
    await store.raise_user_epoch(sub, 1, ttl_seconds=60)
    token = create_access_token(sub, {SEP_CLAIM: 2})
    assert (await get_current_claims(token, store))["sub"] == sub


@pytest.mark.asyncio
async def test_access_de_la_epoca_actual_o_sin_copia_vale() -> None:
    sub = str(uuid.uuid4())
    store = InMemoryTokenStore()
    # Sin copia en Redis (nunca se cortó o venció): no se compara.
    assert (await get_current_claims(create_access_token(sub), store))["sub"] == sub
    await store.raise_user_epoch(sub, 2, ttl_seconds=60)
    actual = create_access_token(sub, {SEP_CLAIM: 2})
    assert (await get_current_claims(actual, store))["sub"] == sub


@pytest.mark.asyncio
async def test_access_con_redis_caido_vale_hasta_su_exp() -> None:
    """fail-open de la lectura: sin Redis no hay copia y el access vale."""
    sub = str(uuid.uuid4())
    store = RedisTokenStore(_BoomRedisClient())  # type: ignore[arg-type]
    token = create_access_token(sub, {SEP_CLAIM: 0})
    assert (await get_current_claims(token, store))["sub"] == sub


# ---------- bump_session_epoch ----------


def _session(epoch: int | None) -> MagicMock:
    """Sesión mockeada: el UPDATE ... RETURNING devuelve ``epoch``; el commit se espía."""
    session = MagicMock()
    session.scalar = AsyncMock(return_value=epoch)
    session.commit = AsyncMock()
    return session


@pytest.mark.asyncio
async def test_bump_sube_la_copia_y_commitea_con_la_epoca_que_devuelve_la_base() -> None:
    """Con la sesión mockeada: usa la época del RETURNING para la copia y commitea."""
    user_id = uuid.uuid4()
    session = _session(3)
    store = InMemoryTokenStore()

    epoch = await bump_session_epoch(session, store, user_id, ttl_seconds=60)

    assert epoch == 3
    session.scalar.assert_awaited_once()
    session.commit.assert_awaited_once()
    assert (await store.session_status(None, None, str(user_id))).user_epoch == 3


@pytest.mark.asyncio
async def test_bump_sin_fila_levanta_y_no_toca_la_copia() -> None:
    user_id = uuid.uuid4()
    session = _session(None)
    store = InMemoryTokenStore()

    with pytest.raises(UserNotFoundError):
        await bump_session_epoch(session, store, user_id, ttl_seconds=60)
    assert (await store.session_status(None, None, str(user_id))).user_epoch is None
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_bump_sin_redis_falla_cerrado_sin_commitear() -> None:
    session = _session(1)
    store = RedisTokenStore(_BoomRedisClient())  # type: ignore[arg-type]

    with pytest.raises(TokenStoreUnavailableError):
        await bump_session_epoch(session, store, uuid.uuid4(), ttl_seconds=60)
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("in_db", "left"),
    [
        # No entró: vuelve la copia de antes, que sigue cortando los tokens más viejos.
        (1, 1),
        # Entró y se perdió la respuesta: deshacerla reviviría lo que se cortó.
        (2, 2),
        # No se puede saber: la que corta.
        (OSError("sin base"), 2),
    ],
)
async def test_bump_con_commit_fallido(in_db: int | Exception, left: int) -> None:
    user_id = uuid.uuid4()
    session = _session(2)
    session.scalar = AsyncMock(side_effect=[2, in_db])
    session.commit = AsyncMock(side_effect=RuntimeError("commit falló"))
    session.rollback = AsyncMock()
    store = InMemoryTokenStore()
    await store.raise_user_epoch(str(user_id), 1, ttl_seconds=60)
    store.advance(20)

    with pytest.raises(RuntimeError, match="commit falló"):
        await bump_session_epoch(session, store, user_id, ttl_seconds=600)

    async def copy() -> int | None:
        return (await store.session_status(None, None, str(user_id))).user_epoch

    assert await copy() == left
    # La repuesta conserva la vida que le quedaba.
    store.advance(41)
    assert await copy() == (None if left == 1 else 2)
    # Con la fila tomada: un corte simultáneo no se puede meter entre leer y reponer.
    recheck = session.scalar.await_args_list[1].args[0]
    assert "FOR NO KEY UPDATE" in str(recheck.compile(dialect=postgresql.dialect()))


# ---------- la copia que quedó por delante de la fila ----------

_LOGIN = {"email": "epoca@example.com", "password": "clave-sintetica-123"}


async def _failed_cut(user: User) -> InMemoryTokenStore:
    """Un corte que entró (época 1) y otro que no se guardó: la copia queda en 2, la fila en 1."""
    store = InMemoryTokenStore()
    await bump_session_epoch(_session(1), store, user.id, ttl_seconds=600)
    session = _session(2)
    session.scalar = AsyncMock(side_effect=[2, OSError("sin base")])
    session.commit = AsyncMock(side_effect=OSError("sin base"))
    session.rollback = AsyncMock()
    with pytest.raises(OSError, match="sin base"):
        await bump_session_epoch(session, store, user.id, ttl_seconds=600)
    assert (await store.session_status(None, None, str(user.id))).user_epoch == 2
    return store


def _db_with_row(user: User, row: int | Exception | None) -> MagicMock:
    """``row``: lo que devuelve la lectura con la fila bloqueada."""
    db = _db_with_user(user)
    db.scalar = AsyncMock(side_effect=[row])
    db.rollback = AsyncMock()
    return db


async def _enter(
    monkeypatch: pytest.MonkeyPatch,
    how: str,
    user: User,
    db: MagicMock,
    store: InMemoryTokenStore,
) -> str:
    """Entra (o renueva) y devuelve el access."""
    monkeypatch.setattr("app.api.v1.auth.authenticate_user", AsyncMock(return_value=user))
    refresh = create_refresh_token(str(user.id), {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: 1})
    body = _LOGIN if how == "token" else {"refresh_token": refresh}
    resp = await _post(db, store, f"/v1/auth/{how}", body)
    assert resp.status_code == 200
    access: str = resp.json()["access_token"]
    return access


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["token", "refresh"])
async def test_despues_de_un_corte_que_no_entro_la_persona_puede_entrar(
    monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    user = User(id=uuid.uuid4(), session_epoch=1)
    store = await _failed_cut(user)
    cut = create_access_token(str(user.id), {SEP_CLAIM: 0})
    store.advance(100)
    db = _db_with_row(user, 1)

    access = await _enter(monkeypatch, how, user, db, store)

    assert (await get_current_claims(access, store))["sub"] == str(user.id)
    # Lo que mató el corte que sí entró sigue muerto, por lo que le quedaba a la copia.
    store.advance(499)
    with pytest.raises(HTTPException):
        await get_current_claims(cut, store)
    store.advance(2)
    assert (await store.session_status(None, None, str(user.id))).user_epoch is None
    locked = db.scalar.await_args.args[0]
    assert "FOR NO KEY UPDATE" in str(locked.compile(dialect=postgresql.dialect()))
    db.rollback.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "row",
    [
        # Un corte en curso que terminó de entrar mientras se esperaba la fila.
        2,
        # La cuenta se borró.
        None,
        # Sin base: no se corrige ahora, pero tampoco se cae el ingreso.
        OSError("sin base"),
    ],
)
@pytest.mark.parametrize("how", ["token", "refresh"])
async def test_la_copia_no_baja_si_la_fila_no_lo_confirma(
    monkeypatch: pytest.MonkeyPatch, how: str, row: int | Exception | None
) -> None:
    user = User(id=uuid.uuid4(), session_epoch=1)
    store = await _failed_cut(user)

    access = await _enter(monkeypatch, how, user, _db_with_row(user, row), store)

    with pytest.raises(HTTPException):
        await get_current_claims(access, store)


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["token", "refresh"])
async def test_un_ingreso_normal_no_bloquea_la_fila(
    monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    user = User(id=uuid.uuid4(), session_epoch=1)
    store = InMemoryTokenStore()
    await bump_session_epoch(_session(1), store, user.id, ttl_seconds=600)
    db = _db_with_row(user, 1)

    await _enter(monkeypatch, how, user, db, store)

    db.scalar.assert_not_awaited()
