"""Borrado de cuenta confirmado con Google (ADR-032 D6), sin DB (UNIT).

Cubre ``POST /v1/users/me/delete-challenge`` y la rama ``google_credential`` de
``DELETE /v1/users/me``: el desafío sirve una sola vez y solo para su usuario, el token
tiene que ser de la misma cuenta de Google y traer el ``nonce``, y en ningún caso que no
sea 204 se borra nada. Sin Redis, sin claves o sin verificador: 503, no 403. El
verificador es un doble: la verificación real del token la cubre
``tests/core/test_google_id_token.py``. Todo con datos sintéticos.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.api.v1.users import DELETE_CHALLENGE_TTL_SECONDS
from app.core.deps import get_db, get_google_verifier, get_token_store
from app.core.google_id_token import (
    GoogleIdentity,
    GoogleKeysUnavailableError,
    InvalidGoogleTokenError,
)
from app.core.security import create_access_token, hash_password
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.main import app
from app.models.user import User


@pytest.fixture(autouse=True)
def _no_billing(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """La baja en Mercado Pago antes de borrar (ADR-043 D7) se prueba contra Postgres en
    ``test_billing_integration.py``; acá se aísla para fijar el único ``DELETE``."""
    cancel = AsyncMock()
    monkeypatch.setattr("app.api.v1.users.cancel_for_account_deletion", cancel)
    return cancel


_URL = "/v1/users/me"
_CHALLENGE_URL = "/v1/users/me/delete-challenge"
_SUB = "google-sub-sintetico"
_CREDENTIAL = "id-token-sintetico"
_PASSWORD = "pw-sintetica-99"
_NOW = datetime(2026, 12, 2, 12, 0, tzinfo=UTC)


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _user(
    user_id: uuid.UUID, *, google_sub: str | None = _SUB, password_hash: str | None = None
) -> User:
    return User(
        id=user_id,
        email="persona@gmail.com",
        password_hash=password_hash,
        google_sub=google_sub,
        display_name="Persona",
        is_ephemeral=False,
        onboarding_completed=True,
        time_zone="UTC",
        preferences={},
        retention_sensitive_days=180,
        created_at=_NOW,
        updated_at=_NOW,
    )


def _db_with_user(user: User | None) -> MagicMock:
    db = MagicMock()
    db.get = AsyncMock(return_value=user)
    db.execute = AsyncMock()
    db.commit = AsyncMock()
    return db


def _identity(
    *, sub: str = _SUB, nonce: str | None = "nonce-1", jti: str = "jti-1"
) -> GoogleIdentity:
    return GoogleIdentity(
        sub=sub,
        email="persona@gmail.com",
        hd=None,
        jti=jti,
        exp=int(time.time()) + 3600,
        nonce=nonce,
    )


class _Verifier:
    """Doble del verificador: devuelve la identidad dada o levanta el error dado."""

    def __init__(self, result: GoogleIdentity | Exception) -> None:
        self._result = result
        self.calls: list[str] = []

    async def verify(self, credential: str) -> GoogleIdentity:
        self.calls.append(credential)
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


async def _send(
    db: MagicMock,
    method: str,
    path: str,
    *,
    headers: dict[str, str] | None,
    body: Any = None,
    store: InMemoryTokenStore | None = None,
    verifier: _Verifier | None = None,
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store or InMemoryTokenStore()
    app.dependency_overrides[get_google_verifier] = lambda: verifier
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            kwargs: dict[str, Any] = {"headers": headers or {}}
            if body is not None:
                kwargs["json"] = body
            return await client.request(method, path, **kwargs)
    finally:
        app.dependency_overrides.clear()


async def _delete_with_google(
    db: MagicMock,
    user_id: uuid.UUID,
    *,
    store: InMemoryTokenStore,
    verifier: _Verifier | None,
    body: Any = None,
) -> httpx.Response:
    return await _send(
        db,
        "DELETE",
        _URL,
        headers=_bearer(user_id),
        body=body if body is not None else {"google_credential": _CREDENTIAL},
        store=store,
        verifier=verifier,
    )


def _assert_not_deleted(db: MagicMock) -> None:
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()


# ---------- desafío ----------


@pytest.mark.asyncio
async def test_desafio_para_una_cuenta_de_google() -> None:
    user_id = uuid.uuid4()
    store = InMemoryTokenStore()

    resp = await _send(
        _db_with_user(_user(user_id)),
        "POST",
        _CHALLENGE_URL,
        headers=_bearer(user_id),
        store=store,
        verifier=_Verifier(_identity()),
    )

    assert resp.status_code == 200
    nonce = resp.json()["nonce"]
    assert len(nonce) >= 32
    assert await store.consume_delete_challenge(str(user_id), nonce) is True


@pytest.mark.asyncio
async def test_desafio_vence_a_los_cinco_minutos() -> None:
    user_id = uuid.uuid4()
    store = InMemoryTokenStore()
    resp = await _send(
        _db_with_user(_user(user_id)),
        "POST",
        _CHALLENGE_URL,
        headers=_bearer(user_id),
        store=store,
        verifier=_Verifier(_identity()),
    )
    store.advance(DELETE_CHALLENGE_TTL_SECONDS + 1)
    assert await store.consume_delete_challenge(str(user_id), resp.json()["nonce"]) is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("google_sub", "password_hash"),
    [(None, "hash-de-relleno"), (_SUB, "hash-de-relleno"), (None, None)],
    ids=["con-contrasena", "con-las-dos", "sin-ninguna"],
)
async def test_desafio_403_si_la_cuenta_no_confirma_con_google(
    google_sub: str | None, password_hash: str | None
) -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id, google_sub=google_sub, password_hash=password_hash))

    resp = await _send(
        db, "POST", _CHALLENGE_URL, headers=_bearer(user_id), verifier=_Verifier(_identity())
    )

    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_desafio_sin_redis_503() -> None:
    class _StoreSinRedis(InMemoryTokenStore):
        async def put_delete_challenge(self, *a: object, **k: object) -> None:
            raise TokenStoreUnavailableError("token store no disponible")

    user_id = uuid.uuid4()
    resp = await _send(
        _db_with_user(_user(user_id)),
        "POST",
        _CHALLENGE_URL,
        headers=_bearer(user_id),
        store=_StoreSinRedis(),
        verifier=_Verifier(_identity()),
    )
    assert resp.status_code == 503


@pytest.mark.asyncio
async def test_desafio_sin_verificador_503_y_no_guarda_nada() -> None:
    """Sin ``GOOGLE_CLIENT_ID`` el borrado no podría confirmarse: no se entrega el nonce."""
    user_id = uuid.uuid4()
    store = InMemoryTokenStore()

    resp = await _send(
        _db_with_user(_user(user_id)), "POST", _CHALLENGE_URL, headers=_bearer(user_id), store=store
    )

    assert resp.status_code == 503
    assert "nonce" not in resp.text
    assert store._challenges == {}


@pytest.mark.asyncio
async def test_desafio_sin_token_401_e_identidad_caduca_401() -> None:
    assert (
        await _send(_db_with_user(None), "POST", _CHALLENGE_URL, headers=None)
    ).status_code == 401
    resp = await _send(_db_with_user(None), "POST", _CHALLENGE_URL, headers=_bearer(uuid.uuid4()))
    assert resp.status_code == 401


# ---------- borrado con Google ----------


@pytest.mark.asyncio
async def test_borra_con_un_token_nuevo_y_el_desafio_vigente() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)
    verifier = _Verifier(_identity())

    resp = await _delete_with_google(db, user_id, store=store, verifier=verifier)

    assert resp.status_code == 204
    assert verifier.calls == [_CREDENTIAL]
    db.commit.assert_awaited_once()
    # El desafío se consumió y el token ya no sirve para entrar.
    assert await store.consume_delete_challenge(str(user_id), "nonce-1") is False
    assert await store.claim_google_token("jti-1", ttl_seconds=60) is False


@pytest.mark.asyncio
async def test_token_del_login_sin_nonce_403() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)

    resp = await _delete_with_google(
        db, user_id, store=store, verifier=_Verifier(_identity(nonce=None))
    )

    assert resp.status_code == 403
    assert resp.json() == {"detail": "confirmacion con google invalida"}
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_nonce_de_otro_usuario_403() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(uuid.uuid4()), "nonce-1", ttl_seconds=300)

    resp = await _delete_with_google(db, user_id, store=store, verifier=_Verifier(_identity()))

    assert resp.status_code == 403
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_el_mismo_nonce_no_sirve_dos_veces() -> None:
    user_id = uuid.uuid4()
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)
    assert await store.consume_delete_challenge(str(user_id), "nonce-1") is True
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(
        db, user_id, store=store, verifier=_Verifier(_identity(jti="jti-2"))
    )

    assert resp.status_code == 403
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_token_de_otra_cuenta_de_google_403_y_no_consume_el_desafio() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)

    resp = await _delete_with_google(
        db, user_id, store=store, verifier=_Verifier(_identity(sub="otro-sub"))
    )

    assert resp.status_code == 403
    _assert_not_deleted(db)
    assert await store.consume_delete_challenge(str(user_id), "nonce-1") is True
    # El sub se compara antes de marcar el jti: el token no quedó marcado.
    assert await store.claim_google_token("jti-1", ttl_seconds=60) is True


@pytest.mark.asyncio
async def test_sub_no_ascii_403_y_no_500() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)

    resp = await _delete_with_google(
        db, user_id, store=store, verifier=_Verifier(_identity(sub="sub-ñandú"))
    )

    assert resp.status_code == 403
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_nonce_que_no_coincide_403_sin_gastar_el_desafio_ni_marcar_el_jti() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)

    resp = await _delete_with_google(
        db, user_id, store=store, verifier=_Verifier(_identity(nonce="nonce-2"))
    )

    assert resp.status_code == 403
    _assert_not_deleted(db)
    assert await store.claim_google_token("jti-1", ttl_seconds=60) is True
    assert await store.consume_delete_challenge(str(user_id), "nonce-1") is True


@pytest.mark.asyncio
async def test_token_ya_usado_403() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)
    assert await store.claim_google_token("jti-1", ttl_seconds=60) is True

    resp = await _delete_with_google(db, user_id, store=store, verifier=_Verifier(_identity()))

    assert resp.status_code == 403
    _assert_not_deleted(db)
    # El desafío se consume antes de marcar el jti: queda gastado y hay que pedir otro.
    assert await store.consume_delete_challenge(str(user_id), "nonce-1") is False


@pytest.mark.asyncio
async def test_token_invalido_403() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(
        db, user_id, store=InMemoryTokenStore(), verifier=_Verifier(InvalidGoogleTokenError())
    )

    assert resp.status_code == 403
    assert _CREDENTIAL not in resp.text
    _assert_not_deleted(db)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "verifier",
    [None, _Verifier(GoogleKeysUnavailableError())],
    ids=["sin-client-id", "sin-claves"],
)
async def test_sin_verificador_o_sin_claves_503(verifier: _Verifier | None) -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(db, user_id, store=InMemoryTokenStore(), verifier=verifier)

    assert resp.status_code == 503
    _assert_not_deleted(db)


@pytest.mark.asyncio
@pytest.mark.parametrize("op", ["consume_delete_challenge", "claim_google_token"])
async def test_sin_redis_503(op: str) -> None:
    store = InMemoryTokenStore()

    async def _boom(*a: object, **k: object) -> bool:
        raise TokenStoreUnavailableError("token store no disponible")

    user_id = uuid.uuid4()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)
    setattr(store, op, _boom)
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(db, user_id, store=store, verifier=_Verifier(_identity()))

    assert resp.status_code == 503
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_cuenta_con_contrasena_no_confirma_con_google() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id, password_hash=hash_password("contrasena-sintetica-42")))
    store = InMemoryTokenStore()
    await store.put_delete_challenge(str(user_id), "nonce-1", ttl_seconds=300)
    verifier = _Verifier(_identity())

    resp = await _delete_with_google(db, user_id, store=store, verifier=verifier)

    assert resp.status_code == 403
    assert verifier.calls == []
    _assert_not_deleted(db)


@pytest.mark.asyncio
async def test_cuenta_de_google_no_confirma_con_contrasena() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(
        db,
        user_id,
        store=InMemoryTokenStore(),
        verifier=_Verifier(_identity()),
        body={"password": "cualquier-cosa-1"},
    )

    assert resp.status_code == 403
    _assert_not_deleted(db)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "sent"),
    [
        ({"password": _PASSWORD, "google_credential": _CREDENTIAL}, [_PASSWORD, _CREDENTIAL]),
        ({"google_credential": ""}, []),
        ({"google_credential": "x" * 9000}, ["x" * 64]),
        ({"google_credential": 12345}, ["12345"]),
        ({}, []),
        ({"password": None}, []),
        ({"password": None, "google_credential": _CREDENTIAL}, [_CREDENTIAL]),
        ({"password": _PASSWORD, "google_credential": None}, [_PASSWORD]),
    ],
    ids=[
        "los-dos",
        "vacio",
        "largo",
        "tipo-mal",
        "ninguno",
        "password-null",
        "password-null-con-google",
        "google-null-con-password",
    ],
)
async def test_body_invalido_422_sin_eco(body: dict[str, Any], sent: list[str]) -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete_with_google(
        db, user_id, store=InMemoryTokenStore(), verifier=_Verifier(_identity()), body=body
    )

    assert resp.status_code == 422
    for value in sent:
        assert value not in resp.text
    _assert_not_deleted(db)
