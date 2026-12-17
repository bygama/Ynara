"""``DELETE /v1/users/me`` sin DB (UNIT): confirmación, statement, 401/403/422/429 y revocación.

El test de integración (``test_users_delete.py``) cubre la cascada real contra Postgres;
este corre en el run default y fija lo que se rompe sin DB:

- 204 con la contraseña correcta: ejecuta UN ``DELETE`` sobre ``users`` filtrado por el
  ``user_id`` del JWT y commitea.
- 403 con la contraseña mal (o una cuenta sin contraseña): no borra ni commitea.
- 401 sin token o con identidad caduca; 422 sin body, con campos de más o con un tipo
  mal (sin eco del valor).
- 429 al pasar el techo, aunque la contraseña sea la correcta, antes de tocar la DB.
- Revoca TODAS las sesiones de la cuenta (marca ``revoke_user``): otra sesión con un
  access vigente da 401 y su refresh no rota. La de otra persona sigue autenticando.

Todo con datos sintéticos.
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
from sqlalchemy.dialects import postgresql

from app.api.v1.users import USER_REVOCATION_MARGIN_SECONDS
from app.core.config import Settings, get_settings
from app.core.deps import get_db, get_token_store
from app.core.security import (
    SID_CLAIM,
    create_access_token,
    create_refresh_token,
    hash_password,
    verify_token,
)
from app.core.token_store import InMemoryTokenStore
from app.main import app
from app.models.user import User


@pytest.fixture(autouse=True)
def _no_billing(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """La baja en Mercado Pago antes de borrar (ADR-043 D7) se prueba contra Postgres en
    ``test_billing_integration.py``; acá se aísla para fijar el único ``DELETE``."""
    cancel = AsyncMock()
    monkeypatch.setattr("app.api.v1.users.cancel_for_account_deletion", cancel)
    return cancel


_PASSWORD = "contrasena-sintetica-42"
# Una sola vez por módulo: bcrypt es caro a propósito.
_PASSWORD_HASH = hash_password(_PASSWORD)
_URL = "/v1/users/me"
_NOW = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)


def _bearer(user_id: uuid.UUID, *, sid: str | None = None) -> dict[str, str]:
    extra = {SID_CLAIM: sid} if sid is not None else None
    return {"Authorization": f"Bearer {create_access_token(str(user_id), extra)}"}


def _user(user_id: uuid.UUID, *, password_hash: str | None = _PASSWORD_HASH) -> User:
    """Un ``User`` transitorio (sin DB), completo para que ``/v1/auth/me`` lo serialice."""
    return User(
        id=user_id,
        email="persona@example.com",
        password_hash=password_hash,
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


async def _send(
    db: MagicMock,
    requests: list[tuple[str, str, dict[str, str] | None, Any]],
    *,
    store: InMemoryTokenStore | None = None,
) -> list[httpx.Response]:
    """Manda ``(método, path, headers, json)`` en orden contra la app con ``db`` y ``store``."""

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    if store is not None:
        app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            out = []
            for method, path, headers, body in requests:
                kwargs: dict[str, Any] = {"headers": headers or {}}
                if body is not None:
                    kwargs["json"] = body
                out.append(await client.request(method, path, **kwargs))
            return out
    finally:
        app.dependency_overrides.clear()


async def _delete(
    db: MagicMock,
    *,
    headers: dict[str, str] | None,
    body: Any = None,
    store: InMemoryTokenStore | None = None,
) -> httpx.Response:
    [resp] = await _send(db, [("DELETE", _URL, headers, body)], store=store)
    return resp


@pytest.mark.asyncio
async def test_borra_la_cuenta_con_la_contrasena_correcta() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete(db, headers=_bearer(user_id), body={"password": _PASSWORD})

    assert resp.status_code == 204
    assert resp.content == b""
    db.commit.assert_awaited_once()
    # El único statement destructivo: DELETE sobre users con el id del JWT.
    [call] = db.execute.await_args_list
    compiled = call.args[0].compile(dialect=postgresql.dialect())
    assert str(compiled).startswith("DELETE FROM users WHERE users.id = ")
    assert list(compiled.params.values()) == [user_id]


@pytest.mark.asyncio
async def test_contrasena_mal_403_y_no_borra() -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete(db, headers=_bearer(user_id), body={"password": "otra-cosa-123"})

    assert resp.status_code == 403
    assert resp.json() == {"detail": "contrasena incorrecta"}
    assert "otra-cosa-123" not in resp.text
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_cuenta_sin_contrasena_403_y_no_borra() -> None:
    """Una cuenta efímera (sin ``password_hash``) no tiene con qué confirmar."""
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id, password_hash=None))

    resp = await _delete(db, headers=_bearer(user_id), body={"password": _PASSWORD})

    assert resp.status_code == 403
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_sin_token_401() -> None:
    db = _db_with_user(None)

    resp = await _delete(db, headers=None, body={"password": _PASSWORD})

    assert resp.status_code == 401
    db.get.assert_not_awaited()
    db.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_identidad_caduca_401() -> None:
    """Token válido de un ``sub`` sin fila: 401 (re-autenticarse), nunca 404."""
    db = _db_with_user(None)

    resp = await _delete(db, headers=_bearer(uuid.uuid4()), body={"password": _PASSWORD})

    assert resp.status_code == 401
    assert resp.headers.get("WWW-Authenticate") == "Bearer"
    db.execute.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [None, {}, {"password": _PASSWORD, "confirm": True}],
    ids=["sin-body", "sin-password", "campo-de-mas"],
)
async def test_body_invalido_422(body: Any) -> None:
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete(db, headers=_bearer(user_id), body=body)

    assert resp.status_code == 422
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_password_de_tipo_mal_422_sin_eco() -> None:
    """El 422 no devuelve el valor mandado en ``password`` (regla #4)."""
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _delete(db, headers=_bearer(user_id), body={"password": 987654321})

    assert resp.status_code == 422
    assert "987654321" not in resp.text
    db.execute.assert_not_awaited()


def _ratelimit_settings(*, delete_max: int) -> Settings:
    return Settings(
        _env_file=None,  # type: ignore[call-arg]
        DATABASE_URL="postgresql://test:test@localhost/test",
        REDIS_URL="redis://localhost:6379/0",
        JWT_SECRET="test-secret-no-usar-en-prod-min-32b",
        ACCOUNT_DELETE_MAX_REQUESTS=delete_max,
        ACCOUNT_DELETE_WINDOW_SECONDS=3600,
    )


@pytest.mark.asyncio
async def test_pasado_el_techo_429_aunque_la_contrasena_sea_correcta(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cada intento cuenta: dos fallidos gastan la cuota y el tercero ya no llega a bcrypt."""
    settings = _ratelimit_settings(delete_max=2)
    for target in ("app.core.ratelimit", "app.api.v1.users"):
        monkeypatch.setattr(f"{target}.get_settings", lambda: settings)
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    headers = _bearer(user_id)

    first, second, third = await _send(
        db,
        [
            ("DELETE", _URL, headers, {"password": "mal-1-xxxxxx"}),
            ("DELETE", _URL, headers, {"password": "mal-2-xxxxxx"}),
            ("DELETE", _URL, headers, {"password": _PASSWORD}),
        ],
        store=InMemoryTokenStore(),
    )

    assert [first.status_code, second.status_code] == [403, 403]
    assert third.status_code == 429
    assert third.headers.get("Retry-After") == "3600"
    # El 429 sale antes de leer el perfil: solo los dos intentos previos lo leyeron.
    assert db.get.await_count == 2
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_revoca_todas_las_sesiones_de_la_cuenta() -> None:
    """Tras el 204, la sesión actual Y otra sesión de la cuenta dan 401 de inmediato.

    ``db.get`` sigue devolviendo el user a propósito: si el 401 viniera de "la fila ya no
    está", este test no probaría la revocación. La otra sesión (otro ``sid``, otro
    dispositivo) tiene un access vigente que nunca pasó por el DELETE: la corta la marca
    de usuario. Su refresh tampoco rota (rama 0 del refresh, antes de leer la DB). La
    sesión de OTRA persona no se toca.
    """
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    current = _bearer(user_id, sid=uuid.uuid4().hex)
    other_sid = uuid.uuid4().hex
    other = _bearer(user_id, sid=other_sid)
    other_refresh = create_refresh_token(str(user_id), {SID_CLAIM: other_sid})
    stranger_id = uuid.uuid4()
    stranger = _bearer(stranger_id, sid=uuid.uuid4().hex)
    store = InMemoryTokenStore()

    # Antes del borrado la otra sesión autentica (el 401 de después no es por el token).
    [before] = await _send(db, [("GET", "/v1/auth/me", other, None)], store=store)
    assert before.status_code == 200

    deleted, again, other_session, other_rotation = await _send(
        db,
        [
            ("DELETE", _URL, current, {"password": _PASSWORD}),
            ("GET", "/v1/auth/me", current, None),
            ("GET", "/v1/auth/me", other, None),
            ("POST", "/v1/auth/refresh", None, {"refresh_token": other_refresh}),
        ],
        store=store,
    )

    assert deleted.status_code == 204
    assert again.status_code == 401
    assert other_session.status_code == 401
    assert other_rotation.status_code == 401
    assert "access_token" not in other_rotation.text
    # La marca es por sub: la sesión de otra persona sigue viva.
    db.get = AsyncMock(return_value=_user(stranger_id))
    [stranger_me] = await _send(db, [("GET", "/v1/auth/me", stranger, None)], store=store)
    assert stranger_me.status_code == 200


@pytest.mark.asyncio
async def test_la_marca_de_usuario_dura_la_vida_del_access_mas_el_margen() -> None:
    """El TTL de la marca es ``JWT_EXPIRE_MINUTES`` más el margen: vencida, ya no queda
    access previo."""
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    other = _bearer(user_id, sid=uuid.uuid4().hex)
    store = InMemoryTokenStore()
    ttl = get_settings().jwt_expire_minutes * 60 + USER_REVOCATION_MARGIN_SECONDS

    [deleted] = await _send(
        db,
        [("DELETE", _URL, _bearer(user_id, sid=uuid.uuid4().hex), {"password": _PASSWORD})],
        store=store,
    )
    assert deleted.status_code == 204
    assert await store.auth_status(None, None, str(user_id)) == (False, False, True)

    store.advance(ttl - 1)
    [still_revoked] = await _send(db, [("GET", "/v1/auth/me", other, None)], store=store)
    assert still_revoked.status_code == 401
    store.advance(2)
    assert await store.auth_status(None, None, str(user_id)) == (False, False, False)


class _StoreSinMarcaDeUsuario(InMemoryTokenStore):
    """``revoke_user`` no-op: aísla la revocación por ``jti`` de la marca de usuario."""

    async def revoke_user(self, sub: str, *, ttl_seconds: int) -> None:
        return None


@pytest.mark.asyncio
async def test_revoca_el_access_sin_sid() -> None:
    """Un access sin ``sid`` (pre-familias) se revoca por su ``jti``.

    Sin la marca de usuario (store que la ignora) y con la fila presente en el mock, el
    único motivo del 401 es la blocklist del ``jti``: otro access del MISMO usuario, sin
    ese ``jti``, sigue autenticando.
    """
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))
    token = create_access_token(str(user_id))
    headers = {"Authorization": f"Bearer {token}"}
    sibling = _bearer(user_id)
    store = _StoreSinMarcaDeUsuario()

    deleted, again, sibling_me = await _send(
        db,
        [
            ("DELETE", _URL, headers, {"password": _PASSWORD}),
            ("GET", "/v1/auth/me", headers, None),
            ("GET", "/v1/auth/me", sibling, None),
        ],
        store=store,
    )

    assert deleted.status_code == 204
    assert again.status_code == 401
    assert sibling_me.status_code == 200
    assert await store.is_revoked(verify_token(token, expected_type="access")["jti"]) is True
    assert await store.auth_status(None, None, str(user_id)) == (False, False, False)
