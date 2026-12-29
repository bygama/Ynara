"""Contraseña y sesiones de la cuenta propia (``services/account_security.py``), sin DB (UNIT).

Cubre ``POST /v1/auth/password/change``, ``/auth/password/set`` (con su desafío) y
``/auth/sessions/revoke-others``: qué se confirma, qué sesiones se cortan, los tokens nuevos
que deja vivos, los límites de intentos y que sin Redis no cambia nada. La base es un doble
con una sola cuenta: el lock de la fila no corre de verdad, solo se fija que la consulta lo
pida. Datos sintéticos.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import jwt
import pytest
from httpx import ASGITransport
from sqlalchemy import Update
from sqlalchemy.dialects import postgresql

from app.core.config import get_settings
from app.core.deps import get_db, get_google_verifier, get_token_store
from app.core.google_id_token import (
    GoogleIdentity,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
)
from app.core.ratelimit import PASSWORD_CHANGE_MAX_REQUESTS, REVOKE_SESSIONS_MAX_REQUESTS
from app.core.security import (
    SEP_CLAIM,
    SID_CLAIM,
    create_access_token,
    create_refresh_token,
    hash_password,
    verify_password,
    verify_token,
)
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.main import app
from app.models.user import User

_CHANGE = "/v1/auth/password/change"
_SET = "/v1/auth/password/set"
_CHALLENGE = "/v1/auth/password/set/challenge"
_REVOKE = "/v1/auth/sessions/revoke-others"
_OLD = "vieja-clave-11"
_NEW = "nueva-clave-77"
_OLD_HASH = hash_password(_OLD)
_SUB = "google-sub-sintetico"


def _user(*, password_hash: str | None = _OLD_HASH, google_sub: str | None = None) -> User:
    return User(
        id=uuid.uuid4(),
        email="persona@ejemplo.com",
        password_hash=password_hash,
        google_sub=google_sub,
        session_epoch=3,
    )


def _db(user: User | None) -> MagicMock:
    """Una base con una cuenta: el ``UPDATE`` de la época la sube y la devuelve."""

    async def _scalar(stmt: Any) -> Any:
        if isinstance(stmt, Update):
            assert user is not None
            user.session_epoch += 1
            return user.session_epoch
        return user

    db = MagicMock()
    db.get = AsyncMock(return_value=user)
    db.scalar = AsyncMock(side_effect=_scalar)
    db.execute = AsyncMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()
    db.identity_map = {}
    return db


def _access(user: User, *, epoch: int | None = None) -> dict[str, str]:
    claims = {
        SID_CLAIM: uuid.uuid4().hex,
        SEP_CLAIM: user.session_epoch if epoch is None else epoch,
    }
    return {"Authorization": f"Bearer {create_access_token(str(user.id), claims)}"}


class _Verifier:
    def __init__(self, result: GoogleIdentity | Exception) -> None:
        self._result = result

    async def verify(self, credential: str) -> GoogleIdentity:
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


def _identity(*, sub: str = _SUB, nonce: str | None = "nonce-1") -> GoogleIdentity:
    return GoogleIdentity(
        sub=sub,
        email="persona@ejemplo.com",
        hd=None,
        jti="jti-google",
        exp=int(time.time()) + 3600,
        nonce=nonce,
    )


async def _send(
    db: MagicMock,
    store: InMemoryTokenStore,
    path: str,
    headers: dict[str, str],
    body: Any = None,
    *,
    verifier: _Verifier | None = None,
    method: str = "POST",
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    app.dependency_overrides[get_google_verifier] = lambda: verifier
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.request(method, path, headers=headers, json=body)
    finally:
        app.dependency_overrides.clear()


def _change_body(**overrides: str) -> dict[str, str]:
    return {"current_password": _OLD, "new_password": _NEW, **overrides}


def _set_body(**overrides: str) -> dict[str, str]:
    return {"google_credential": "id-token-sintetico", "new_password": _NEW, **overrides}


def _assert_unchanged(db: MagicMock, user: User, password_hash: str | None) -> None:
    assert user.password_hash == password_hash
    db.commit.assert_not_awaited()


def _bearer(res: httpx.Response) -> dict[str, str]:
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


# ---------- cambiar la contraseña ----------


@pytest.mark.asyncio
async def test_cambia_corta_las_otras_sesiones_y_deja_viva_esta() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    mine, other = _access(user), _access(user)
    other_refresh = create_refresh_token(str(user.id), {SID_CLAIM: "otra", SEP_CLAIM: 3})
    await store.put_password_reset_code(str(user.id), "ABCD2345", ttl_seconds=1800)

    res = await _send(db, store, _CHANGE, mine, _change_body())

    assert res.status_code == 200
    assert user.password_hash is not None
    assert verify_password(_NEW, user.password_hash)
    db.commit.assert_awaited_once()
    # La otra sesión deja de andar (access y refresh), y también los tokens viejos de esta.
    for old in (other, mine):
        assert (await _send(db, store, _REVOKE, old)).status_code == 401
    refreshed = await _send(db, store, "/v1/auth/refresh", {}, {"refresh_token": other_refresh})
    assert refreshed.status_code == 401
    # Los que devolvió valen, los dos con la época nueva.
    body = res.json()
    assert verify_token(body["access_token"], expected_type="access")[SEP_CLAIM] == 4
    assert verify_token(body["refresh_token"], expected_type="refresh")[SEP_CLAIM] == 4
    assert (await _send(db, store, _REVOKE, _bearer(res))).status_code == 200
    # Un código de recuperación pedido antes ya no sirve.
    assert not await store.consume_password_reset_code(str(user.id), "ABCD2345", max_attempts=5)


@pytest.mark.asyncio
async def test_pide_la_fila_con_lock_y_da_de_baja_los_dispositivos() -> None:
    user = _user()
    db = _db(user)

    await _send(db, InMemoryTokenStore(), _CHANGE, _access(user), _change_body())

    select_stmt = db.scalar.await_args_list[0].args[0]
    assert "FOR NO KEY UPDATE" in str(select_stmt.compile(dialect=postgresql.dialect()))
    assert select_stmt.get_execution_options()["populate_existing"] is True
    [call] = db.execute.await_args_list
    assert str(call.args[0]).startswith("DELETE FROM device_tokens WHERE device_tokens.user_id")


@pytest.mark.asyncio
@pytest.mark.parametrize("password_hash", [_OLD_HASH, None])
async def test_la_actual_mal_o_una_cuenta_sin_contrasena_dan_el_mismo_403(
    password_hash: str | None,
) -> None:
    user = _user(password_hash=password_hash, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()

    res = await _send(
        db, store, _CHANGE, _access(user), _change_body(current_password="otra-clave-99")
    )

    assert res.status_code == 403
    assert res.json() == {"detail": "contrasena incorrecta"}
    _assert_unchanged(db, user, password_hash)
    # La sesión sigue viva: un error de tipeo no la corta.
    assert (await _send(db, store, _REVOKE, _access(user))).status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "new_password",
    ["corta-1", "sinnumeros-largos", "password1234", "persona-2026-ok", "x1" * 65],
)
async def test_la_nueva_sigue_las_reglas_del_alta_sin_eco(new_password: str) -> None:
    user = _user()
    db = _db(user)

    res = await _send(
        db, InMemoryTokenStore(), _CHANGE, _access(user), _change_body(new_password=new_password)
    )

    assert res.status_code == 422
    assert res.json()["detail"][0]["loc"] == ["body", "new_password"]
    assert new_password not in res.text
    _assert_unchanged(db, user, _OLD_HASH)


@pytest.mark.asyncio
async def test_pasado_el_limite_da_429_aunque_la_actual_este_bien() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    wrong = _change_body(current_password="otra-clave-99")
    for _ in range(PASSWORD_CHANGE_MAX_REQUESTS):
        assert (await _send(db, store, _CHANGE, _access(user), wrong)).status_code == 403

    res = await _send(db, store, _CHANGE, _access(user), _change_body())

    assert res.status_code == 429
    assert int(res.headers["Retry-After"]) > 0
    _assert_unchanged(db, user, _OLD_HASH)
    # Sin intentos de contraseña igual puede cortar una sesión ajena.
    assert (await _send(db, store, _REVOKE, _access(user))).status_code == 200


@pytest.mark.asyncio
async def test_de_dos_cambios_a_la_vez_el_segundo_no_pasa_aunque_redis_no_avise() -> None:
    """El segundo ya pasó la auth cuando el primero commitea: lo frena la época de la fila."""
    user = _user()
    db = _db(user)
    first, second = _access(user), _access(user)
    assert (
        await _send(db, InMemoryTokenStore(), _CHANGE, first, _change_body())
    ).status_code == 200
    after_first = user.password_hash

    # Otro store, sin la copia de la época: el access del segundo pasa la auth.
    res = await _send(
        db, InMemoryTokenStore(), _CHANGE, second, _change_body(new_password="tercera-clave-55")
    )

    assert res.status_code == 401
    assert user.password_hash == after_first
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [_CHANGE, _SET, _CHALLENGE, _REVOKE])
async def test_sin_token_con_uno_vencido_o_un_refresh_401(path: str) -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    body = {_CHANGE: _change_body(), _SET: _set_body()}.get(path)
    refresh = create_refresh_token(str(user.id), {SEP_CLAIM: 3})
    settings = get_settings()
    expired = jwt.encode(
        {"sub": str(user.id), "type": "access", "exp": int(time.time()) - 60, SEP_CLAIM: 3},
        settings.jwt_secret,
        algorithm=settings.jwt_algorithm,
    )

    for headers in ({}, *({"Authorization": f"Bearer {t}"} for t in (refresh, expired))):
        assert (await _send(db, store, path, headers, body)).status_code == 401
    _assert_unchanged(db, user, _OLD_HASH)


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [_CHANGE, _SET, _REVOKE])
async def test_sin_redis_503_con_rollback_y_sin_tokens(path: str) -> None:
    class _NoEpoch(InMemoryTokenStore):
        async def raise_user_epoch(self, *a: object, **k: object) -> None:
            raise TokenStoreUnavailableError("token store no disponible")

    user = _user() if path != _SET else _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), _NoEpoch()
    await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)
    body = {_CHANGE: _change_body(), _SET: _set_body()}.get(path)

    res = await _send(db, store, path, _access(user), body, verifier=_Verifier(_identity()))

    assert res.status_code == 503
    assert "access_token" not in res.text
    db.commit.assert_not_awaited()
    db.rollback.assert_awaited_once()


@pytest.mark.asyncio
async def test_la_cuenta_que_ya_no_existe_401() -> None:
    ghost = _user()
    for path, body in ((_CHANGE, _change_body()), (_SET, _set_body()), (_REVOKE, None)):
        res = await _send(_db(None), InMemoryTokenStore(), path, _access(ghost), body)
        assert res.status_code == 401


# ---------- crear la contraseña de una cuenta de Google ----------


@pytest.mark.asyncio
async def test_crear_con_el_desafio_y_google() -> None:
    user = _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()
    challenge = await _send(db, store, _CHALLENGE, _access(user), verifier=_Verifier(_identity()))
    nonce = challenge.json()["nonce"]
    verifier = _Verifier(_identity(nonce=nonce))
    other = _access(user)

    res = await _send(db, store, _SET, _access(user), _set_body(), verifier=verifier)

    assert (challenge.status_code, res.status_code) == (200, 200)
    assert user.password_hash is not None
    assert verify_password(_NEW, user.password_hash)
    assert user.google_sub == _SUB  # se sigue entrando también con Google
    assert (await _send(db, store, _REVOKE, other)).status_code == 401
    # Ya tiene contraseña: ni otro desafío ni otra creación.
    again = await _send(db, store, _CHALLENGE, _bearer(res), verifier=verifier)
    assert again.status_code == 403
    assert (
        await _send(db, store, _SET, _bearer(res), _set_body(), verifier=verifier)
    ).status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("caso", "status"),
    [
        ("otra_cuenta_de_google", 403),
        ("sin_nonce", 403),
        ("desafio_de_borrado", 403),
        ("token_invalido", 403),
        ("token_ya_usado", 403),
        ("con_contrasena", 403),
        ("sin_google", 403),
        ("sin_claves", 503),
        ("sin_verificador", 503),
    ],
)
async def test_crear_no_pasa_sin_una_confirmacion_valida(caso: str, status: int) -> None:
    user = _user(password_hash=None, google_sub=_SUB)
    store = InMemoryTokenStore()
    verifier: _Verifier | None = _Verifier(_identity())
    if caso == "desafio_de_borrado":
        await store.put_delete_challenge(str(user.id), "nonce-1", ttl_seconds=300)
    else:
        await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)
    if caso == "otra_cuenta_de_google":
        verifier = _Verifier(_identity(sub="otro-sub"))
    elif caso == "sin_nonce":
        verifier = _Verifier(_identity(nonce=None))
    elif caso == "token_invalido":
        verifier = _Verifier(InvalidGoogleTokenError())
    elif caso == "token_ya_usado":
        await store.claim_google_token("jti-google", ttl_seconds=300)
    elif caso == "con_contrasena":
        user.password_hash = _OLD_HASH
    elif caso == "sin_google":
        user.google_sub = None
    elif caso == "sin_claves":
        verifier = _Verifier(GoogleKeysUnavailableError())
    elif caso == "sin_verificador":
        verifier = None
    before = user.password_hash
    db = _db(user)

    res = await _send(db, store, _SET, _access(user), _set_body(), verifier=verifier)

    assert res.status_code == status
    _assert_unchanged(db, user, before)


@pytest.mark.asyncio
async def test_el_desafio_de_la_contrasena_no_borra_la_cuenta() -> None:
    user = _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()
    await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)

    res = await _send(
        db,
        store,
        "/v1/users/me",
        _access(user),
        {"google_credential": "id-token-sintetico"},
        verifier=_Verifier(_identity()),
        method="DELETE",
    )

    assert res.status_code == 403
    db.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_una_nueva_con_el_mail_no_gasta_el_desafio() -> None:
    user = _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()
    await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)

    res = await _send(
        db,
        store,
        _SET,
        _access(user),
        _set_body(new_password="persona-2026-ok"),
        verifier=_Verifier(_identity()),
    )

    assert res.status_code == 422
    assert await store.consume_password_challenge(str(user.id), "nonce-1") is True


@pytest.mark.asyncio
async def test_si_otro_pedido_le_puso_contrasena_mientras_confirmaba_403() -> None:
    """La confirmación va sin lock: bajo el lock se vuelve a mirar la cuenta."""
    before = _user(password_hash=None, google_sub=_SUB)
    after = _user(password_hash=_OLD_HASH, google_sub=_SUB)
    after.id = before.id
    db, store = _db(after), InMemoryTokenStore()
    db.get = AsyncMock(return_value=before)
    await store.put_password_challenge(str(before.id), "nonce-1", ttl_seconds=300)

    res = await _send(
        db, store, _SET, _access(before), _set_body(), verifier=_Verifier(_identity())
    )

    assert res.status_code == 403
    _assert_unchanged(db, after, _OLD_HASH)


# ---------- cerrar las otras sesiones ----------


@pytest.mark.asyncio
async def test_cerrar_las_otras_deja_viva_esta_y_no_toca_la_contrasena() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    other = _access(user)

    res = await _send(db, store, _REVOKE, _access(user))

    assert res.status_code == 200
    assert user.password_hash == _OLD_HASH
    assert (await _send(db, store, _REVOKE, other)).status_code == 401
    assert (await _send(db, store, _REVOKE, _bearer(res))).status_code == 200


@pytest.mark.asyncio
async def test_cerrar_las_otras_tiene_su_propio_limite() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    for _ in range(REVOKE_SESSIONS_MAX_REQUESTS):
        assert (await _send(db, store, _REVOKE, _access(user))).status_code == 200

    assert (await _send(db, store, _REVOKE, _access(user))).status_code == 429
