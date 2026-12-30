"""``POST /v1/auth/refresh`` sin DB (UNIT): las barreras de la cuenta borrada.

Los tests de refresh de ``test_auth.py`` (``integration``) cubren rotación, retry-safe,
breach y rate-limit con usuarios reales. Este corre en el run default y fija las dos
barreras de una cuenta borrada desde otra sesión: la marca ``revoke_user`` en Redis
(rama 0, sin leer la DB) y la fila ausente en ``users`` (rama 0-bis, para cuando Redis
está caído). Las dos dan el 401 uniforme, no emiten tokens y NO consumen el ``jti``
viejo (van antes del gate atómico ``revoke_if_absent``).

Todo con datos sintéticos.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, MagicMock

import httpx
import jwt
import pytest
from httpx import ASGITransport

from app.core.config import get_settings
from app.core.deps import UNAUTHORIZED_DETAIL, get_db, get_token_store
from app.core.security import SID_CLAIM, create_refresh_token, verify_token
from app.core.token_store import InMemoryTokenStore
from app.main import app
from app.models.user import User


def _db_with_user(user: User | None) -> MagicMock:
    db = MagicMock()
    db.get = AsyncMock(return_value=user)
    return db


async def _refresh(db: MagicMock, store: InMemoryTokenStore, token: str) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post("/v1/auth/refresh", json={"refresh_token": token})
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_refresh_de_user_sin_fila_401_sin_tokens_y_sin_consumir_el_jti() -> None:
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})
    old_jti = verify_token(token, expected_type="refresh")["jti"]
    db = _db_with_user(None)
    store = InMemoryTokenStore()

    resp = await _refresh(db, store, token)

    assert resp.status_code == 401
    assert resp.json() == {"detail": UNAUTHORIZED_DETAIL}
    assert resp.headers.get("WWW-Authenticate") == "Bearer"
    assert "access_token" not in resp.text
    assert "refresh_token" not in resp.text
    # Buscó la fila por el sub del token.
    db.get.assert_awaited_once_with(User, user_id)
    # El jti viejo no se consumió: la rama corre antes del gate atómico.
    assert await store.is_revoked(old_jti) is False


@pytest.mark.asyncio
async def test_refresh_de_user_con_fila_sigue_rotando() -> None:
    """Contraste: con la fila presente, la misma request rota y consume el jti viejo."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})
    old_jti = verify_token(token, expected_type="refresh")["jti"]
    store = InMemoryTokenStore()

    resp = await _refresh(_db_with_user(User(id=user_id)), store, token)

    assert resp.status_code == 200
    body = resp.json()
    assert body["access_token"]
    assert body["refresh_token"] != token
    assert verify_token(body["refresh_token"], expected_type="refresh")["sub"] == str(user_id)
    assert await store.is_revoked(old_jti) is True


@pytest.mark.asyncio
@pytest.mark.parametrize("with_claim", [True, False])
async def test_rotar_no_es_volver_a_entrar(with_claim: bool) -> None:
    """``auth_time`` se copia, también en el reintento; sin el claim, sale del ``iat`` viejo."""
    user_id, signed_in = uuid.uuid4(), int(time.time()) - 7200
    settings = get_settings()
    payload = {
        "sub": str(user_id),
        "type": "refresh",
        "jti": uuid.uuid4().hex,
        "exp": int(time.time()) + 3600,
        "iat": int(time.time()) - 600 if with_claim else signed_in,
        SID_CLAIM: uuid.uuid4().hex,
        **({"auth_time": signed_in} if with_claim else {}),
    }
    token = jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    db, store = _db_with_user(User(id=user_id)), InMemoryTokenStore()

    for _ in range(2):  # el primero rota; el segundo es el reintento de red
        body = (await _refresh(db, store, token)).json()
        access = verify_token(body["access_token"], expected_type="access")
        rotated = verify_token(body["refresh_token"], expected_type="refresh")
        assert access["auth_time"] == rotated["auth_time"] == signed_in


@pytest.mark.asyncio
async def test_refresh_con_sub_que_no_es_uuid_401_sin_tocar_la_db() -> None:
    token = create_refresh_token("no-es-un-uuid")
    db = _db_with_user(None)

    resp = await _refresh(db, InMemoryTokenStore(), token)

    assert resp.status_code == 401
    db.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_refresh_de_familia_revocada_no_lee_la_db() -> None:
    """La rama 0 (familia revocada) sigue cortando antes, sin la lectura nueva."""
    sid = uuid.uuid4().hex
    token = create_refresh_token(str(uuid.uuid4()), {SID_CLAIM: sid})
    store = InMemoryTokenStore()
    await store.revoke_family(sid, ttl_seconds=60)
    db = _db_with_user(None)

    resp = await _refresh(db, store, token)

    assert resp.status_code == 401
    db.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_refresh_de_usuario_revocado_401_sin_leer_la_db_ni_consumir_el_jti() -> None:
    """La marca de ``revoke_user`` (cuenta borrada) corta en la rama 0, antes de la DB.

    La fila está presente a propósito: el 401 sale de la marca en Redis, no de la
    lectura por PK (que ni ocurre).
    """
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})
    old_jti = verify_token(token, expected_type="refresh")["jti"]
    store = InMemoryTokenStore()
    await store.revoke_user(str(user_id), ttl_seconds=60)
    db = _db_with_user(User(id=user_id))

    resp = await _refresh(db, store, token)

    assert resp.status_code == 401
    assert resp.json() == {"detail": UNAUTHORIZED_DETAIL}
    assert "refresh_token" not in resp.text
    db.get.assert_not_awaited()
    assert await store.is_revoked(old_jti) is False


@pytest.mark.asyncio
async def test_refresh_sin_sid_de_usuario_revocado_tambien_401() -> None:
    """Un refresh viejo sin ``sid`` no esquiva la marca: el ``sub`` se chequea igual."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id))
    store = InMemoryTokenStore()
    await store.revoke_user(str(user_id), ttl_seconds=60)
    db = _db_with_user(User(id=user_id))

    resp = await _refresh(db, store, token)

    assert resp.status_code == 401
    db.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_refresh_de_otro_usuario_revocado_no_afecta() -> None:
    """La marca es por ``sub``: revocar a otra persona no frena este refresh."""
    user_id = uuid.uuid4()
    token = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})
    store = InMemoryTokenStore()
    await store.revoke_user(str(uuid.uuid4()), ttl_seconds=60)

    resp = await _refresh(_db_with_user(User(id=user_id)), store, token)

    assert resp.status_code == 200
