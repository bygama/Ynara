"""Tests UNIT (sin DB) del registro por invitación.

Cubren lo que no necesita Postgres: la normalización y la generación de códigos, el
estado que ve el panel, los schemas del wire y el 403 del register (con
``consume_invite`` reemplazado). El consumo real, la carrera por el último cupo y el
panel admin contra la base están en ``tests/api/test_auth_invites.py`` (integración).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from httpx import ASGITransport
from pydantic import ValidationError

from app.api.v1 import _invites as invites_gate
from app.api.v1 import auth as auth_router
from app.core.config import get_settings
from app.core.constants import INVITE_CODE_MAX_LENGTH
from app.core.deps import get_current_admin, get_db, get_token_store
from app.core.token_store import InMemoryTokenStore
from app.main import app
from app.models.invite_code import InviteCode
from app.schemas.auth import RegisterRequest
from app.schemas.invite_code import InviteCodeCreate
from app.services import invites
from app.services.invites import (
    InviteRejectedError,
    generate_invite_code,
    invite_status,
    normalize_invite_code,
    to_invite_out,
)

_NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)


def _invite(**overrides: object) -> InviteCode:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "code": "BETA-1",
        "max_uses": 3,
        "uses": 0,
        "is_active": True,
        "expires_at": None,
        "created_at": _NOW - timedelta(days=1),
    }
    values.update(overrides)
    return InviteCode(**values)


def test_normalize_invite_code() -> None:
    assert normalize_invite_code("  beta-unsam \n") == "BETA-UNSAM"


def test_generate_invite_code_sin_caracteres_ambiguos() -> None:
    codes = {generate_invite_code() for _ in range(200)}
    assert len(codes) == 200
    for code in codes:
        assert len(code) == 10
        assert not set(code) & set("01ILOUV")
        assert normalize_invite_code(code) == code


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({}, "active"),
        ({"uses": 3}, "exhausted"),
        ({"expires_at": _NOW - timedelta(seconds=1)}, "expired"),
        ({"expires_at": _NOW + timedelta(days=1)}, "active"),
        ({"is_active": False, "uses": 3}, "inactive"),
        ({"is_active": False, "expires_at": _NOW - timedelta(days=1)}, "inactive"),
    ],
)
def test_invite_status(overrides: dict[str, object], expected: str) -> None:
    assert invite_status(_invite(**overrides), now=_NOW) == expected


def test_to_invite_out_calcula_remaining() -> None:
    out = to_invite_out(_invite(uses=2), now=_NOW)
    assert out.remaining == 1
    assert out.status == "active"


def test_invite_code_create_normaliza_y_valida() -> None:
    body = InviteCodeCreate.model_validate({"code": " beta-unsam ", "max_uses": 5})
    assert body.code == "BETA-UNSAM"
    assert InviteCodeCreate.model_validate({"max_uses": 1}).code is None
    for bad in (
        {"code": "BETA-1", "max_uses": 1},
        {"code": "con espacio", "max_uses": 1},
    ):
        with pytest.raises(ValidationError):
            InviteCodeCreate.model_validate(bad)
    for bad_max in (0, 10_001):
        with pytest.raises(ValidationError):
            InviteCodeCreate.model_validate({"max_uses": bad_max})
    with pytest.raises(ValidationError):
        InviteCodeCreate.model_validate({"max_uses": 1, "expires_at": "2026-12-31T00:00:00"})
    with pytest.raises(ValidationError):
        InviteCodeCreate.model_validate(
            {"max_uses": 1, "expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()}
        )
    future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    assert InviteCodeCreate.model_validate({"max_uses": 1, "expires_at": future}).expires_at


def test_register_request_acepta_invite_code_opcional() -> None:
    base = {"email": "a@example.com", "password": "supersecreta1"}
    assert RegisterRequest.model_validate(base).invite_code is None
    assert RegisterRequest.model_validate({**base, "invite_code": "BETA"}).invite_code == "BETA"
    too_long = "X" * (INVITE_CODE_MAX_LENGTH + 1)
    with pytest.raises(ValidationError) as excinfo:
        RegisterRequest.model_validate({**base, "invite_code": too_long})
    # hide_input_in_errors: el str() del error no repite el código. El 422 del wire lo
    # cubre test_register_422_no_devuelve_el_codigo.
    assert too_long not in str(excinfo.value)


async def test_consume_invite_sin_codigo_no_toca_la_base() -> None:
    """Sin código (o en blanco) rechaza antes de ir a la sesión."""
    for raw in (None, "", "   "):
        with pytest.raises(InviteRejectedError) as excinfo:
            await invites.consume_invite(None, raw)  # type: ignore[arg-type]
        assert excinfo.value.reason == "invite_required"


class _FakeSession:
    """Sesión mínima: el register con un código rechazado solo hace rollback."""

    def __init__(self) -> None:
        self.rolled_back = False

    async def rollback(self) -> None:
        self.rolled_back = True


@pytest.mark.parametrize(
    "reason", ["invite_required", "invite_invalid", "invite_exhausted", "invite_expired"]
)
async def test_register_403_con_code(monkeypatch: pytest.MonkeyPatch, reason: str) -> None:
    """Con la exigencia prendida, un rechazo da 403 ``{code, message}`` y rollback."""
    settings = get_settings().model_copy(update={"auth_invite_required": True})
    monkeypatch.setattr(auth_router, "get_settings", lambda: settings)

    async def _reject(session: object, raw_code: str | None) -> uuid.UUID:
        raise InviteRejectedError(reason)  # type: ignore[arg-type]

    async def _must_not_register(*args: object, **kwargs: object) -> None:
        raise AssertionError("no debe crear el usuario sin un código usable")

    monkeypatch.setattr(invites_gate, "consume_invite", _reject)
    monkeypatch.setattr(auth_router, "register_user", _must_not_register)

    session = _FakeSession()

    async def _override_db() -> AsyncIterator[_FakeSession]:
        yield session

    store = InMemoryTokenStore()
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            resp = await client.post(
                "/v1/auth/register",
                json={
                    "email": "a@example.com",
                    "password": "supersecreta1",
                    "invite_code": "SECRETO-123",
                },
            )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 403
    detail = resp.json()["detail"]
    assert detail["code"] == reason
    assert detail["message"]
    assert "SECRETO-123" not in resp.text
    assert session.rolled_back


def test_exigencia_prendida_por_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sin la variable, la beta queda cerrada (la suite la apaga en el conftest)."""
    from app.core.config import Settings

    monkeypatch.delenv("AUTH_INVITE_REQUIRED", raising=False)
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]
        DATABASE_URL="postgresql://test:test@localhost/test",
        REDIS_URL="redis://localhost:6379/0",
        JWT_SECRET="test-secret-no-usar-en-prod-min-32b",
    )
    assert settings.auth_invite_required is True


@pytest.mark.parametrize("invite_code", [None, "", "   "])
async def test_register_sin_codigo_no_hashea_ni_consume(
    monkeypatch: pytest.MonkeyPatch, invite_code: str | None
) -> None:
    """Sin código, 403 ``invite_required`` antes del bcrypt y sin tocar la base."""
    settings = get_settings().model_copy(update={"auth_invite_required": True})
    monkeypatch.setattr(auth_router, "get_settings", lambda: settings)

    def _must_not_hash(password: str) -> str:
        raise AssertionError("no debe hashear sin código")

    async def _must_not_consume(*args: object, **kwargs: object) -> None:
        raise AssertionError("no debe consumir sin código")

    monkeypatch.setattr(invites_gate, "hash_password", _must_not_hash)
    monkeypatch.setattr(invites_gate, "consume_invite", _must_not_consume)

    session = _FakeSession()

    async def _override_db() -> AsyncIterator[_FakeSession]:
        yield session

    store = InMemoryTokenStore()
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    body: dict[str, object] = {"email": "a@example.com", "password": "supersecreta1"}
    if invite_code is not None:
        body["invite_code"] = invite_code
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            resp = await client.post("/v1/auth/register", json=body)
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "invite_required"


async def _post_with_fake_db(
    path: str, body: dict[str, object], *, admin: bool = False
) -> httpx.Response:
    """POST sin base: la validación del body corta antes de que el handler use la sesión."""
    session = _FakeSession()

    async def _override_db() -> AsyncIterator[_FakeSession]:
        yield session

    store = InMemoryTokenStore()
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    if admin:
        app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.post(path, json=body)
    finally:
        app.dependency_overrides.clear()


async def test_register_422_no_devuelve_el_codigo() -> None:
    """Un ``invite_code`` demasiado largo da 422 sin ecoar el valor (regla #4)."""
    too_long = "SECRETO-" + "X" * INVITE_CODE_MAX_LENGTH
    resp = await _post_with_fake_db(
        "/v1/auth/register",
        {"email": "a@example.com", "password": "supersecreta1", "invite_code": too_long},
    )
    assert resp.status_code == 422
    assert too_long not in resp.text
    error = next(e for e in resp.json()["detail"] if e["loc"][-1] == "invite_code")
    assert error["input"] == "[scrubbed]"


@pytest.mark.parametrize(
    "body",
    [
        {"code": "BETA", "max_uses": 1},
        {"max_uses": 1, "expires_at": (datetime.now(UTC) - timedelta(days=1)).isoformat()},
    ],
    ids=["codigo_corto", "vencimiento_pasado"],
)
async def test_admin_create_invalido_da_422_y_no_500(body: dict[str, object]) -> None:
    """Los ``field_validator`` que levantan ``ValueError`` salen como 422 serializable.

    Pydantic deja la excepción en ``ctx["error"]``; sin normalizarla, el handler de
    validación de ``main.py`` no podía serializarla y el 422 salía como 500.
    """
    resp = await _post_with_fake_db("/v1/admin/invite-codes", body, admin=True)
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert detail
    assert all(isinstance(e.get("ctx", {}), dict) for e in detail)


async def test_register_422_por_campo_faltante_no_devuelve_secretos() -> None:
    """Un ``missing`` trae el body entero como ``input``: ni el password ni el código vuelven."""
    resp = await _post_with_fake_db(
        "/v1/auth/register", {"password": "supersecreta1", "invite_code": "SECRETO-123"}
    )
    assert resp.status_code == 422
    assert "supersecreta1" not in resp.text
    assert "SECRETO-123" not in resp.text
