"""Contraseña y sesiones de la cuenta propia (``services/account_security.py``), sin DB (UNIT).

Cubre ``POST /v1/auth/password/change``, ``/auth/password/set`` (con su desafío) y
``/auth/sessions/revoke-others``: qué se confirma, qué sesiones se cortan, los tokens nuevos
que deja vivos, los límites de intentos y que sin Redis no cambia nada. También que ninguno
cuenta como volver a entrar. La base es un doble
con una sola cuenta: el lock de la fila no corre de verdad, solo se fija que la consulta lo
pida. Datos sintéticos.
"""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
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
from app.core.ratelimit import (
    PASSWORD_CHANGE_MAX_PER_USER,
    PASSWORD_CHANGE_MAX_REQUESTS,
    REVOKE_SESSIONS_MAX_PER_USER,
    REVOKE_SESSIONS_MAX_REQUESTS,
)
from app.core.security import (
    SEP_CLAIM,
    SID_CLAIM,
    create_access_token,
    create_refresh_token,
    hash_password,
    verify_password,
    verify_token,
)
from app.core.token_store import (
    InMemoryTokenStore,
    RedisTokenStore,
    TokenStore,
    TokenStoreUnavailableError,
)
from app.main import app
from app.models.user import User

_CHANGE = "/v1/auth/password/change"
_SET = "/v1/auth/password/set"
_CHALLENGE = "/v1/auth/password/set/challenge"
_REVOKE = "/v1/auth/sessions/revoke-others"
_ME = "/v1/auth/me"
_OLD = "vieja-clave-11"
_NEW = "nueva-clave-77"
_OLD_HASH = hash_password(_OLD)
_SUB = "google-sub-sintetico"
_NOW = datetime(2026, 12, 29, tzinfo=UTC)


def _user(*, password_hash: str | None = _OLD_HASH, google_sub: str | None = None) -> User:
    return User(
        id=uuid.uuid4(),
        email="persona@ejemplo.com",
        password_hash=password_hash,
        google_sub=google_sub,
        session_epoch=3,
        is_ephemeral=False,
        time_zone="America/Argentina/Buenos_Aires",
        preferences={},
        retention_sensitive_days=90,
        onboarding_completed=True,
        created_at=_NOW,
        updated_at=_NOW,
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


def _login(user: User, **claims: object) -> tuple[dict[str, str], str]:
    """Una sesión: el header con su access, y su refresh."""
    claims = {SID_CLAIM: uuid.uuid4().hex, SEP_CLAIM: user.session_epoch, **claims}
    access = create_access_token(str(user.id), claims)
    return {"Authorization": f"Bearer {access}"}, create_refresh_token(str(user.id), claims)


def _access(user: User) -> dict[str, str]:
    return _login(user)[0]


async def _alive(db: MagicMock, store: InMemoryTokenStore, headers: dict[str, str]) -> bool:
    res = await _send(db, store, _ME, headers, method="GET")
    assert res.status_code in (200, 401)
    return res.status_code == 200


async def _revoke(
    db: MagicMock, store: InMemoryTokenStore, session: tuple[dict[str, str], str]
) -> httpx.Response:
    headers, refresh = session
    return await _send(db, store, _REVOKE, headers, {"refresh_token": refresh})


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
    store: TokenStore,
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
    await store.put_password_reset_code(
        str(user.id), "ABCD2345", ttl_seconds=1800, requested_at_ms=0
    )

    res = await _send(db, store, _CHANGE, mine, _change_body())

    assert res.status_code == 200
    assert user.password_hash is not None
    assert verify_password(_NEW, user.password_hash)
    db.commit.assert_awaited_once()
    # La otra sesión deja de andar (access y refresh), y también los tokens viejos de esta.
    for old in (other, mine):
        assert not await _alive(db, store, old)
    refreshed = await _send(db, store, "/v1/auth/refresh", {}, {"refresh_token": other_refresh})
    assert refreshed.status_code == 401
    # Los que devolvió valen, los dos con la época nueva.
    body = res.json()
    assert verify_token(body["access_token"], expected_type="access")[SEP_CLAIM] == 4
    assert verify_token(body["refresh_token"], expected_type="refresh")[SEP_CLAIM] == 4
    assert await _alive(db, store, _bearer(res))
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
    assert await _alive(db, store, _access(user))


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
    mine = _login(user)
    wrong = _change_body(current_password="otra-clave-99")
    for _ in range(PASSWORD_CHANGE_MAX_REQUESTS):
        assert (await _send(db, store, _CHANGE, mine[0], wrong)).status_code == 403

    res = await _send(db, store, _CHANGE, mine[0], _change_body())

    assert res.status_code == 429
    assert int(res.headers["Retry-After"]) > 0
    _assert_unchanged(db, user, _OLD_HASH)
    # Sin intentos de contraseña igual puede cortar una sesión ajena.
    assert (await _revoke(db, store, mine)).status_code == 200


@pytest.mark.asyncio
async def test_una_sesion_que_insiste_no_le_gasta_los_intentos_a_otra() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    stolen, wrong = _access(user), _change_body(current_password="otra-clave-99")
    for _ in range(PASSWORD_CHANGE_MAX_PER_USER * 2):
        last = await _send(db, store, _CHANGE, stolen, wrong)
    assert last.status_code == 429

    assert (await _send(db, store, _CHANGE, _access(user), _change_body())).status_code == 200


@pytest.mark.asyncio
async def test_estrenar_sesiones_no_esquiva_el_tope_de_la_cuenta() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    wrong = _change_body(current_password="otra-clave-99")
    statuses = [
        (await _send(db, store, _CHANGE, _access(user), wrong)).status_code
        for _ in range(PASSWORD_CHANGE_MAX_PER_USER + 1)
    ]
    assert statuses == [403] * PASSWORD_CHANGE_MAX_PER_USER + [429]


@pytest.mark.asyncio
@pytest.mark.parametrize("current_password", [_OLD, "otra-clave-99"])
async def test_sin_redis_no_dice_si_la_contrasena_esta_bien(current_password: str) -> None:
    class _NoCounter(InMemoryTokenStore):
        async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
            return 0  # lo que devuelve la de Redis cuando no responde

    user = _user()
    db, store = _db(user), _NoCounter()
    await store.put_password_reset_code(
        str(user.id), "ABCD2345", ttl_seconds=1800, requested_at_ms=0
    )

    res = await _send(
        db, store, _CHANGE, _access(user), _change_body(current_password=current_password)
    )

    assert res.status_code == 503
    db.scalar.assert_not_awaited()  # ni se leyó la cuenta
    _assert_unchanged(db, user, _OLD_HASH)
    assert await store.consume_password_reset_code(str(user.id), "ABCD2345", max_attempts=5)


@pytest.mark.asyncio
@pytest.mark.parametrize("current_password", [_OLD, "otra-clave-99"])
async def test_con_el_cliente_de_redis_roto_da_el_mismo_503(current_password: str) -> None:
    redis = MagicMock()
    redis.eval = redis.mget = AsyncMock(side_effect=RuntimeError("redis down"))
    user = _user()
    db = _db(user)
    body = _change_body(current_password=current_password)

    res = await _send(db, RedisTokenStore(redis), _CHANGE, _access(user), body)

    assert res.status_code == 503
    db.scalar.assert_not_awaited()
    _assert_unchanged(db, user, _OLD_HASH)


@pytest.mark.asyncio
async def test_una_contrasena_errada_no_borra_el_codigo_pendiente() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    await store.put_password_reset_code(
        str(user.id), "ABCD2345", ttl_seconds=1800, requested_at_ms=0
    )

    wrong = _change_body(current_password="otra-clave-99")
    assert (await _send(db, store, _CHANGE, _access(user), wrong)).status_code == 403

    assert await store.consume_password_reset_code(str(user.id), "ABCD2345", max_attempts=5)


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
    body = {_CHANGE: _change_body(), _SET: _set_body(), _REVOKE: {"refresh_token": "x"}}.get(path)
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
    mine, refresh = _login(user)
    body = {_CHANGE: _change_body(), _SET: _set_body()}.get(path, {"refresh_token": refresh})

    res = await _send(db, store, path, mine, body, verifier=_Verifier(_identity()))

    assert res.status_code == 503
    assert "access_token" not in res.text
    db.commit.assert_not_awaited()
    db.rollback.assert_awaited_once()


@pytest.mark.asyncio
async def test_la_cuenta_que_ya_no_existe_401() -> None:
    mine, refresh = _login(_user())
    bodies = {_CHANGE: _change_body(), _SET: _set_body(), _REVOKE: {"refresh_token": refresh}}
    for path, body in bodies.items():
        res = await _send(_db(None), InMemoryTokenStore(), path, mine, body)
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
    assert not await _alive(db, store, other)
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

    res = await _revoke(db, store, _login(user))

    assert res.status_code == 200
    assert user.password_hash == _OLD_HASH
    assert not await _alive(db, store, other)
    assert await _alive(db, store, _bearer(res))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "caso",
    ["basura", "un_access", "otra_sesion", "otra_cuenta", "epoca_vieja", "rotado", "sin_sid"],
)
async def test_con_un_access_robado_solo_no_se_cierra_nada(caso: str) -> None:
    """Sin el refresh vigente de esta misma sesión: 403, sin tokens y sin gastar el cupo."""
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    sid = uuid.uuid4().hex
    mine, refresh = _login(user, sid=sid)
    if caso == "basura":
        refresh = "no-es-un-token"
    elif caso == "un_access":
        refresh = mine["Authorization"].removeprefix("Bearer ")
    elif caso == "otra_sesion":
        refresh = _login(user)[1]
    elif caso == "otra_cuenta":
        refresh = _login(_user(), sid=sid)[1]
    elif caso == "epoca_vieja":
        refresh = _login(user, sid=sid, sep=2)[1]
    elif caso == "rotado":
        jti = verify_token(refresh, expected_type="refresh")["jti"]
        await store.revoke(jti, ttl_seconds=60)
    else:
        mine, refresh = _login(user, sid=None)
    other = _access(user)

    for _ in range(REVOKE_SESSIONS_MAX_REQUESTS + 1):
        res = await _revoke(db, store, (mine, refresh))
        assert res.status_code == 403
        assert res.json() == {"detail": "sesion no confirmada"}

    db.commit.assert_not_awaited()
    assert await _alive(db, store, other)
    # La dueña de esa misma sesión, con su refresh, todavía puede.
    owner = _login(user, sid=sid)
    assert (await _revoke(db, store, owner)).status_code == 200


@pytest.mark.asyncio
async def test_si_no_se_pudo_cortar_el_refresh_de_esta_sesion_sigue_valiendo() -> None:
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    mine = _login(user)
    store.raise_user_epoch = AsyncMock(  # type: ignore[method-assign]
        side_effect=TokenStoreUnavailableError("token store no disponible")
    )

    assert (await _revoke(db, store, mine)).status_code == 503

    jti = verify_token(mine[1], expected_type="refresh")["jti"]
    assert not await store.is_revoked(jti)


@pytest.mark.asyncio
async def test_cerrar_las_otras_tiene_su_propio_limite() -> None:
    """Cada vez estrena sesión, así que lo frena el tope de la cuenta."""
    user = _user()
    db, store = _db(user), InMemoryTokenStore()
    for _ in range(REVOKE_SESSIONS_MAX_PER_USER):
        assert (await _revoke(db, store, _login(user))).status_code == 200

    assert (await _revoke(db, store, _login(user))).status_code == 429


# ---------- la hora del login ----------


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [_CHANGE, _SET, _REVOKE])
async def test_ninguno_cuenta_como_volver_a_entrar(path: str) -> None:
    """El panel de admin mide ``auth_time``: con tokens nuevos no se puede estirar la sesión."""
    signed_in = int(time.time()) - 3 * 24 * 3600
    user = _user() if path != _SET else _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()
    await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)
    mine, refresh = _login(user, auth_time=signed_in)
    body = {_CHANGE: _change_body(), _SET: _set_body()}.get(path, {"refresh_token": refresh})

    res = await _send(db, store, path, mine, body, verifier=_Verifier(_identity()))

    assert res.status_code == 200
    for kind in ("access", "refresh"):
        payload = verify_token(res.json()[f"{kind}_token"], expected_type=kind)
        assert payload["auth_time"] == signed_in
        assert payload["iat"] > signed_in


# ---------- lo que queda en el log ----------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "event"),
    [(_CHANGE, "password_changed"), (_SET, "password_set"), (_REVOKE, "sessions_cut")],
)
async def test_deja_el_tipo_y_el_id_en_el_log_y_nada_mas(
    path: str, event: str, caplog: pytest.LogCaptureFixture
) -> None:
    user = _user() if path != _SET else _user(password_hash=None, google_sub=_SUB)
    db, store = _db(user), InMemoryTokenStore()
    await store.put_password_challenge(str(user.id), "nonce-1", ttl_seconds=300)
    mine, refresh = _login(user)
    body = {_CHANGE: _change_body(), _SET: _set_body()}.get(path, {"refresh_token": refresh})

    with caplog.at_level(logging.INFO, logger="app.services.auth"):
        await _send(db, store, path, mine, body, verifier=_Verifier(_identity()))

    logged = [r.getMessage() for r in caplog.records if r.name == "app.services.auth"]
    assert logged == [f"security_event: type={event} user_id={user.id}"]
