"""Restablecer la contraseña con el código del mail (ADR-034 D3 y D4), sin DB (UNIT).

Cubre ``POST /v1/auth/password/reset`` y el service ``reset_password``: el código sirve una
sola vez y solo para su cuenta, mail desconocido, código incorrecto o vencido dan el mismo
400, la contraseña nueva sigue las reglas del register, el éxito corta las sesiones y
limpia el bloqueo del login, y sin Redis es 503. La DB es un doble (``MagicMock``): la
lectura con ``FOR UPDATE`` y el ``UPDATE ... RETURNING`` de la época. Datos sintéticos.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.deps import get_db, get_token_store
from app.core.ratelimit import register_login_failure
from app.core.security import hash_password, verify_password
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.main import app
from app.models.user import User
from app.services.password_reset import (
    RESET_CODE_ALPHABET,
    RESET_CODE_LENGTH,
    RESET_CODE_TTL_SECONDS,
    format_reset_code,
    generate_reset_code,
    normalize_reset_code,
)

_URL = "/v1/auth/password/reset"
_EMAIL = "persona@ejemplo.com"
_CODE = "ABCD2345"
_NEW_PASSWORD = "nueva-clave-77"
_NOW = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)


def _user(user_id: uuid.UUID, *, password_hash: str | None) -> User:
    return User(
        id=user_id,
        email=_EMAIL,
        password_hash=password_hash,
        google_sub=None,
        display_name="Persona",
        is_ephemeral=False,
        onboarding_completed=True,
        time_zone="UTC",
        preferences={},
        retention_sensitive_days=180,
        session_epoch=0,
        is_admin=False,
        created_at=_NOW,
        updated_at=_NOW,
    )


def _db(user: User | None, *, epoch: int = 1) -> MagicMock:
    """La primera ``scalar`` es la lectura de la cuenta; la segunda, la época nueva."""
    db = MagicMock()
    db.scalar = AsyncMock(side_effect=[user, epoch])
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()
    db.identity_map = {}
    return db


async def _post(
    db: MagicMock, store: InMemoryTokenStore, body: Any, *, ip: str = "127.0.0.1"
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app, client=(ip, 50000))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(_URL, json=body)
    finally:
        app.dependency_overrides.clear()


def _body(**overrides: str) -> dict[str, str]:
    return {"email": _EMAIL, "code": _CODE, "new_password": _NEW_PASSWORD, **overrides}


async def _store_with_code(user_id: uuid.UUID) -> InMemoryTokenStore:
    store = InMemoryTokenStore()
    await store.put_password_reset_code(
        str(user_id), _CODE, ttl_seconds=RESET_CODE_TTL_SECONDS, requested_at_ms=0
    )
    return store


# ---------- el código ----------


def test_el_codigo_tiene_8_caracteres_del_alfabeto_sin_ambiguos() -> None:
    codes = {generate_reset_code() for _ in range(200)}
    assert all(len(code) == RESET_CODE_LENGTH for code in codes)
    assert all(set(code) <= set(RESET_CODE_ALPHABET) for code in codes)
    assert len(codes) > 190
    assert not set("0O1IL") & set(RESET_CODE_ALPHABET)
    assert len(RESET_CODE_ALPHABET) == 31


def test_normalizar_ignora_mayusculas_espacios_y_guiones() -> None:
    assert normalize_reset_code("abcd-2345") == _CODE
    assert normalize_reset_code(" ABCD 2345 ") == _CODE
    assert format_reset_code(_CODE) == "ABCD-2345"
    # Largo distinto o caracteres fuera del alfabeto: no es un código.
    assert normalize_reset_code("ABCD234") is None
    assert normalize_reset_code("ABCD23450") is None
    assert normalize_reset_code("ABCD0345") is None


# ---------- éxito ----------


@pytest.mark.asyncio
async def test_con_el_codigo_cambia_la_contrasena_y_corta_las_sesiones() -> None:
    user_id = uuid.uuid4()
    user = _user(user_id, password_hash=hash_password("vieja-clave-11"))
    db = _db(user, epoch=4)
    store = await _store_with_code(user_id)

    res = await _post(db, store, _body(code="abcd-2345"))

    assert res.status_code == 204
    assert user.password_hash is not None
    assert verify_password(_NEW_PASSWORD, user.password_hash)
    db.commit.assert_awaited_once()
    # La época subió en Redis: los access de antes dejan de valer.
    status = await store.session_status("jti-viejo", None, str(user_id))
    assert status.user_epoch == 4
    # El código ya se usó.
    assert await store.consume_password_reset_code(str(user_id), _CODE, max_attempts=5) is False


@pytest.mark.asyncio
async def test_el_exito_limpia_el_bloqueo_del_login_de_ese_mail_desde_esa_ip() -> None:
    user_id = uuid.uuid4()
    db = _db(_user(user_id, password_hash=hash_password("vieja-clave-11")))
    store = await _store_with_code(user_id)
    for _ in range(10):
        await register_login_failure(store, ip="127.0.0.1", email=_EMAIL)
    assert store._flags  # hay bloqueo

    res = await _post(db, store, _body())

    assert res.status_code == 204
    assert not any(key.startswith("auth:lockout:login:") for key in store._flags)


# ---------- el mismo 400 ----------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "caso", ["sin_cuenta", "sin_contrasena", "admin", "codigo_otro", "sin_forma"]
)
async def test_el_mismo_400_y_no_cambia_nada(caso: str) -> None:
    user_id = uuid.uuid4()
    user = _user(user_id, password_hash=hash_password("vieja-clave-11"))
    old_hash = user.password_hash
    body = _body()
    if caso == "sin_cuenta":
        db = _db(None)
    elif caso == "sin_contrasena":
        user.password_hash = None
        db = _db(user)
    elif caso == "admin":
        # A un admin nunca se le manda un código; si alguno quedara, tampoco sirve.
        user.is_admin = True
        db = _db(user)
    elif caso == "codigo_otro":
        db = _db(user)
        body = _body(code="ZZZZ9999")
    else:
        db = _db(user)
        body = _body(code="no-es-un-codigo")
    store = await _store_with_code(user_id)

    res = await _post(db, store, body)

    assert res.status_code == 400
    assert res.json() == {"detail": "codigo invalido o vencido"}
    db.commit.assert_not_awaited()
    if caso != "sin_contrasena":
        assert user.password_hash == old_hash
    if caso == "admin":
        # El código de la cuenta no se tocó: se consultó contra un id que nadie tiene.
        assert await store.consume_password_reset_code(str(user_id), _CODE, max_attempts=5)
    # Nada de lo enviado vuelve en la respuesta (regla #4).
    assert _EMAIL not in res.text
    assert _NEW_PASSWORD not in res.text


@pytest.mark.asyncio
async def test_un_codigo_vencido_da_400() -> None:
    user_id = uuid.uuid4()
    db = _db(_user(user_id, password_hash=hash_password("vieja-clave-11")))
    store = await _store_with_code(user_id)
    store.advance(RESET_CODE_TTL_SECONDS + 1)

    res = await _post(db, store, _body())

    assert res.status_code == 400
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_un_codigo_sin_forma_no_gasta_un_intento() -> None:
    user_id = uuid.uuid4()
    store = await _store_with_code(user_id)
    for _ in range(6):
        res = await _post(
            _db(_user(user_id, password_hash=hash_password("vieja-clave-11"))),
            store,
            _body(code="nope"),
        )
        assert res.status_code == 400

    res = await _post(
        _db(_user(user_id, password_hash=hash_password("vieja-clave-11"))), store, _body()
    )
    assert res.status_code == 204


# ---------- validación, rate-limit y Redis ----------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "password",
    ["corta1", "sinnumeros-larga", "password123", "persona-1234"],
)
async def test_la_contrasena_nueva_sigue_las_reglas_del_register(password: str) -> None:
    user_id = uuid.uuid4()
    db = _db(_user(user_id, password_hash=hash_password("vieja-clave-11")))
    store = await _store_with_code(user_id)

    res = await _post(db, store, _body(new_password=password))

    assert res.status_code == 422
    assert password not in res.text
    db.scalar.assert_not_awaited()
    # La validación va antes que el código: sigue vivo.
    assert await store.consume_password_reset_code(str(user_id), _CODE, max_attempts=5) is True


@pytest.mark.asyncio
async def test_rate_limit_por_ip_y_mail_aunque_la_cuenta_no_exista() -> None:
    store = InMemoryTokenStore()
    statuses = []
    for _ in range(11):
        res = await _post(_db(None), store, _body())
        statuses.append(res.status_code)
    assert statuses[:10] == [400] * 10
    assert statuses[10] == 429
    assert "Retry-After" in res.headers

    # Desde otra IP el mismo mail sigue: nadie le traba el reset a otra persona.
    res = await _post(_db(None), store, _body(), ip="10.0.0.2")
    assert res.status_code == 400


@pytest.mark.asyncio
async def test_rate_limit_por_ip_con_muchos_mails() -> None:
    store = InMemoryTokenStore()
    statuses = []
    for i in range(31):
        res = await _post(_db(None), store, _body(email=f"persona{i}@ejemplo.com"))
        statuses.append(res.status_code)
    assert statuses[:30] == [400] * 30
    assert statuses[30] == 429


@pytest.mark.asyncio
async def test_sin_redis_da_503_y_no_cambia_nada() -> None:
    user_id = uuid.uuid4()
    user = _user(user_id, password_hash=hash_password("vieja-clave-11"))
    old_hash = user.password_hash
    db = _db(user)
    store = InMemoryTokenStore()
    store.consume_password_reset_code = AsyncMock(  # type: ignore[method-assign]
        side_effect=TokenStoreUnavailableError("token store no disponible")
    )

    res = await _post(db, store, _body())

    assert res.status_code == 503
    assert user.password_hash == old_hash
    db.commit.assert_not_awaited()
    db.rollback.assert_awaited()


@pytest.mark.asyncio
async def test_sin_redis_da_503_tambien_sin_cuenta() -> None:
    # Si el mail desconocido diera 400 con Redis caído, el 503 diría qué mails tienen cuenta.
    store = InMemoryTokenStore()
    store.consume_password_reset_code = AsyncMock(  # type: ignore[method-assign]
        side_effect=TokenStoreUnavailableError("token store no disponible")
    )

    res = await _post(_db(None), store, _body())

    assert res.status_code == 503


@pytest.mark.asyncio
async def test_si_falla_el_corte_de_sesiones_da_503_y_el_codigo_ya_se_gasto() -> None:
    user_id = uuid.uuid4()
    db = _db(_user(user_id, password_hash=hash_password("vieja-clave-11")))
    store = await _store_with_code(user_id)
    store.raise_user_epoch = AsyncMock(  # type: ignore[method-assign]
        side_effect=TokenStoreUnavailableError("token store no disponible")
    )

    res = await _post(db, store, _body())

    assert res.status_code == 503
    db.commit.assert_not_awaited()
    db.rollback.assert_awaited()
    # El código se consumió antes del corte: hay que pedir otro.
    assert await store.consume_password_reset_code(str(user_id), _CODE, max_attempts=5) is False
