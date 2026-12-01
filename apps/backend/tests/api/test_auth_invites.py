"""Tests de INTEGRACIÓN del registro por invitación y de su panel admin.

Cubre ``POST /v1/auth/register`` con ``AUTH_INVITE_REQUIRED`` prendido (la suite lo
apaga en ``tests/conftest.py``; acá se prende con un ``get_settings`` propio) y las
tres rutas de ``/v1/admin/invite-codes``:

- alta con código válido (descuenta un uso y la cuenta puede loguearse con el hash
  precalculado), normalización del código, y cada 403
  con su ``code``: sin código, inexistente, dado de baja, sin cupo y vencido;
- el 409 por email duplicado devuelve el uso consumido (misma transacción);
- con la exigencia apagada, el código se ignora;
- **la carrera por el último cupo**: dos registros concurrentes, cada uno con su
  propia conexión y commits reales, contra un código con un solo lugar libre;
- admin: alta (con código generado o propio, 409 si se repite), listado con uso y
  estado, baja idempotente (404 si no existe), rastro en ``admin_audit`` sin el código,
  y 401 para un usuario que no es admin.

Mismo setup que ``tests/api/test_auth.py`` y ``test_admin_audit.py``: ``ASGITransport``
contra la app real y ``get_db`` overrideado con el ``db_session`` del fixture (savepoint
revertido al final). La carrera no puede usar ese fixture (una sola conexión no se pisa
consigo misma), así que abre sesiones propias contra ``db_engine`` y limpia a mano.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.v1 import _invites as invites_gate
from app.api.v1 import auth as auth_router
from app.core.config import get_settings
from app.core.deps import get_db, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.main import app
from app.models.admin_audit import AdminAudit
from app.models.invite_code import InviteCode
from app.models.user import User

pytestmark = pytest.mark.integration

_PASSWORD = "supersecreta1"


@pytest.fixture
def invites_required(monkeypatch: pytest.MonkeyPatch) -> None:
    """Prende ``AUTH_INVITE_REQUIRED`` solo para el router de auth."""
    settings = get_settings().model_copy(update={"auth_invite_required": True})
    monkeypatch.setattr(auth_router, "get_settings", lambda: settings)


def _client_for(db_session: AsyncSession) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    store = InMemoryTokenStore()
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _seed_invite(
    session: AsyncSession,
    *,
    code: str,
    max_uses: int = 3,
    uses: int = 0,
    is_active: bool = True,
    expires_at: datetime | None = None,
) -> InviteCode:
    invite = InviteCode(
        code=code, max_uses=max_uses, uses=uses, is_active=is_active, expires_at=expires_at
    )
    session.add(invite)
    await session.flush()
    await session.refresh(invite)
    return invite


async def _uses(session: AsyncSession, invite_id: uuid.UUID) -> int:
    value = await session.scalar(
        select(InviteCode.uses)
        .where(InviteCode.id == invite_id)
        .execution_options(populate_existing=True)
    )
    assert value is not None
    return value


def _unique_email(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}@example.com"


async def _register(
    client: httpx.AsyncClient, *, email: str, invite_code: str | None
) -> httpx.Response:
    body: dict[str, str] = {"email": email, "password": _PASSWORD}
    if invite_code is not None:
        body["invite_code"] = invite_code
    return await client.post("/v1/auth/register", json=body)


# ---------------------------------------------------------------------------
# Registro con la exigencia prendida
# ---------------------------------------------------------------------------


@pytest.mark.usefixtures("invites_required")
async def test_register_con_codigo_valido_descuenta_un_uso(db_session: AsyncSession) -> None:
    invite = await _seed_invite(db_session, code="BETA-OK1", max_uses=2)
    invite_id = invite.id  # antes de los requests: comparten la sesión (ver el test del 409)
    client = _client_for(db_session)
    try:
        email = _unique_email("ok")
        async with client:
            resp = await _register(client, email=email, invite_code="BETA-OK1")
            # El alta con código usa el hash calculado ANTES del consumo
            # (``admit_with_invite``): la cuenta tiene que poder loguearse con él.
            login = await client.post(
                "/v1/auth/token", json={"email": email, "password": _PASSWORD}
            )
        assert resp.status_code == 201
        assert login.status_code == 200
        assert await _uses(db_session, invite_id) == 1
    finally:
        app.dependency_overrides.clear()


@pytest.mark.usefixtures("invites_required")
async def test_register_normaliza_el_codigo(db_session: AsyncSession) -> None:
    """Un código tipeado en minúsculas y con espacios en los bordes sirve igual."""
    invite = await _seed_invite(db_session, code="BETA-NORM")
    client = _client_for(db_session)
    try:
        async with client:
            resp = await _register(client, email=_unique_email("norm"), invite_code="  beta-norm ")
        assert resp.status_code == 201
        assert await _uses(db_session, invite.id) == 1
    finally:
        app.dependency_overrides.clear()


@pytest.mark.usefixtures("invites_required")
@pytest.mark.parametrize(
    ("seed", "sent", "expected_code"),
    [
        (None, None, "invite_required"),
        (None, "   ", "invite_required"),
        (None, "NO-EXISTE", "invite_invalid"),
        ({"code": "BETA-BAJA", "is_active": False}, "BETA-BAJA", "invite_invalid"),
        ({"code": "BETA-LLENO", "max_uses": 2, "uses": 2}, "BETA-LLENO", "invite_exhausted"),
        (
            {"code": "BETA-VENCIDO", "expires_at": datetime.now(UTC) - timedelta(days=1)},
            "BETA-VENCIDO",
            "invite_expired",
        ),
    ],
)
async def test_register_rechaza_con_403_y_code(
    db_session: AsyncSession,
    seed: dict[str, object] | None,
    sent: str | None,
    expected_code: str,
) -> None:
    """Cada motivo de rechazo da 403 con su ``code`` y no crea el usuario."""
    if seed is not None:
        await _seed_invite(db_session, **seed)  # type: ignore[arg-type]
    email = _unique_email("rechazo")
    client = _client_for(db_session)
    try:
        async with client:
            resp = await _register(client, email=email, invite_code=sent)
        assert resp.status_code == 403
        detail = resp.json()["detail"]
        assert detail["code"] == expected_code
        assert isinstance(detail["message"], str) and detail["message"]
        # Regla #4: ni el código enviado ni el email vuelven en la respuesta.
        if sent and sent.strip():
            assert sent not in resp.text
        assert email not in resp.text
        count = await db_session.scalar(
            select(func.count()).select_from(User).where(User.email == email)
        )
        assert count == 0
    finally:
        app.dependency_overrides.clear()


@pytest.mark.usefixtures("invites_required")
async def test_register_409_devuelve_el_uso(db_session: AsyncSession) -> None:
    """Email duplicado: el rollback del alta deshace también el uso consumido."""
    invite = await _seed_invite(db_session, code="BETA-DUP", max_uses=5)
    # El id se guarda ANTES: el rollback del 409 corre sobre esta misma sesión y expira
    # el objeto, así que leer ``invite.id`` después dispararía un lazy load sin greenlet.
    invite_id = invite.id
    email = _unique_email("dup")
    client = _client_for(db_session)
    try:
        async with client:
            first = await _register(client, email=email, invite_code="BETA-DUP")
            assert first.status_code == 201
            second = await _register(client, email=email, invite_code="BETA-DUP")
        assert second.status_code == 409
        assert await _uses(db_session, invite_id) == 1
    finally:
        app.dependency_overrides.clear()


async def test_register_sin_exigencia_ignora_el_codigo(db_session: AsyncSession) -> None:
    """Con ``AUTH_INVITE_REQUIRED=false`` (default de la suite) el código no se consume."""
    invite = await _seed_invite(db_session, code="BETA-IGNORADO", max_uses=1)
    client = _client_for(db_session)
    try:
        async with client:
            sin_codigo = await _register(client, email=_unique_email("libre"), invite_code=None)
            con_codigo = await _register(
                client, email=_unique_email("libre"), invite_code="BETA-IGNORADO"
            )
            codigo_basura = await _register(
                client, email=_unique_email("libre"), invite_code="NO-EXISTE"
            )
        assert sin_codigo.status_code == 201
        assert con_codigo.status_code == 201
        assert codigo_basura.status_code == 201
        assert await _uses(db_session, invite.id) == 0
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# Carrera por el último cupo
# ---------------------------------------------------------------------------


@pytest.mark.usefixtures("invites_required")
async def test_carrera_por_el_ultimo_cupo(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dos registros simultáneos con un solo lugar libre: entra uno, el otro da 403.

    Cada request abre su PROPIA sesión contra ``db_engine`` (conexiones distintas,
    commits reales), así que los dos ``UPDATE`` compiten de verdad por el lock de la
    fila. Un ``asyncio.Barrier`` justo antes de ``consume_invite`` (después del bcrypt)
    hace que los dos lleguen juntos al descuento. Con un SELECT seguido de UPDATE, los
    dos verían ``uses=1 < 2`` y pasarían el cupo.
    """
    code = f"RACE-{uuid.uuid4().hex[:8].upper()}"
    emails = [_unique_email("race-a"), _unique_email("race-b")]
    async with AsyncSession(db_engine, expire_on_commit=False) as setup:
        invite = InviteCode(code=code, max_uses=2, uses=1)
        setup.add(invite)
        await setup.commit()
        invite_id = invite.id

    barrier = asyncio.Barrier(2)
    real_consume = invites_gate.consume_invite

    async def _consume_together(session: AsyncSession, raw_code: str | None) -> uuid.UUID:
        # Con timeout: si un request no llega al descuento, el otro no espera para siempre.
        async with asyncio.timeout(10):
            await barrier.wait()
        return await real_consume(session, raw_code)

    monkeypatch.setattr(invites_gate, "consume_invite", _consume_together)

    async def _own_session() -> AsyncIterator[AsyncSession]:
        async with AsyncSession(db_engine, expire_on_commit=False) as session:
            yield session

    app.dependency_overrides[get_db] = _own_session
    store = InMemoryTokenStore()
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            async with asyncio.timeout(30):
                responses = await asyncio.gather(
                    *(_register(client, email=email, invite_code=code) for email in emails)
                )
        statuses = sorted(resp.status_code for resp in responses)
        assert statuses == [201, 403]
        rejected = next(resp for resp in responses if resp.status_code == 403)
        assert rejected.json()["detail"]["code"] == "invite_exhausted"

        async with AsyncSession(db_engine) as check:
            assert (
                await check.scalar(select(InviteCode.uses).where(InviteCode.id == invite_id)) == 2
            )
            created = await check.scalar(
                select(func.count()).select_from(User).where(User.email.in_(emails))
            )
            assert created == 1
    finally:
        app.dependency_overrides.clear()
        async with AsyncSession(db_engine) as cleanup:
            await cleanup.execute(
                text("DELETE FROM users WHERE email = ANY(:emails)"), {"emails": emails}
            )
            await cleanup.execute(
                text("DELETE FROM invite_codes WHERE id = :id"), {"id": invite_id}
            )
            await cleanup.commit()


# ---------------------------------------------------------------------------
# Panel admin
# ---------------------------------------------------------------------------


async def _seed_user(session: AsyncSession, *, is_admin: bool) -> User:
    user = User(is_admin=is_admin)
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def test_admin_crea_lista_y_da_de_baja(db_session: AsyncSession) -> None:
    admin = await _seed_user(db_session, is_admin=True)
    headers = _bearer(admin.id)
    expires = (datetime.now(UTC) + timedelta(days=10)).isoformat()
    client = _client_for(db_session)
    try:
        async with client:
            generated = await client.post(
                "/v1/admin/invite-codes", json={"max_uses": 5}, headers=headers
            )
            custom = await client.post(
                "/v1/admin/invite-codes",
                json={"code": " beta-unsam ", "max_uses": 2, "expires_at": expires},
                headers=headers,
            )
            repeated = await client.post(
                "/v1/admin/invite-codes",
                json={"code": "BETA-UNSAM", "max_uses": 1},
                headers=headers,
            )
            assert generated.status_code == 201
            assert custom.status_code == 201
            assert repeated.status_code == 409

            gen_body = generated.json()
            assert len(gen_body["code"]) == 10
            assert gen_body["status"] == "active"
            assert gen_body["uses"] == 0 and gen_body["remaining"] == 5
            custom_body = custom.json()
            assert custom_body["code"] == "BETA-UNSAM"
            assert custom_body["expires_at"] is not None

            listed = await client.get("/v1/admin/invite-codes", headers=headers)
            assert listed.status_code == 200
            codes = {item["code"]: item for item in listed.json()["items"]}
            assert {"BETA-UNSAM", gen_body["code"]} <= codes.keys()

            deleted = await client.delete(
                f"/v1/admin/invite-codes/{custom_body['id']}", headers=headers
            )
            again = await client.delete(
                f"/v1/admin/invite-codes/{custom_body['id']}", headers=headers
            )
            missing = await client.delete(f"/v1/admin/invite-codes/{uuid.uuid4()}", headers=headers)
            assert deleted.status_code == 204
            assert again.status_code == 204
            assert missing.status_code == 404

            listed = await client.get("/v1/admin/invite-codes", headers=headers)
            after = {item["code"]: item for item in listed.json()["items"]}
            assert after["BETA-UNSAM"]["status"] == "inactive"
            assert after["BETA-UNSAM"]["is_active"] is False

        # Rastro en admin_audit: dos altas y UNA baja (la segunda es idempotente), sin
        # el código en la meta (regla #4).
        rows = (
            await db_session.scalars(select(AdminAudit).where(AdminAudit.admin_id == admin.id))
        ).all()
        actions = sorted(row.action for row in rows)
        assert actions == [
            "invite_code.create",
            "invite_code.create",
            "invite_code.deactivate",
        ]
        for row in rows:
            assert row.target_type == "invite_code"
            assert "BETA-UNSAM" not in str(row.meta)
            assert gen_body["code"] not in str(row.meta)
    finally:
        app.dependency_overrides.clear()


async def test_admin_lista_uso_y_estados(db_session: AsyncSession) -> None:
    admin = await _seed_user(db_session, is_admin=True)
    await _seed_invite(db_session, code="ST-ACTIVO", max_uses=3, uses=1)
    await _seed_invite(db_session, code="ST-LLENO", max_uses=2, uses=2)
    await _seed_invite(
        db_session, code="ST-VENCIDO", expires_at=datetime.now(UTC) - timedelta(hours=1)
    )
    await _seed_invite(db_session, code="ST-BAJA", is_active=False, max_uses=1, uses=1)
    client = _client_for(db_session)
    try:
        async with client:
            resp = await client.get("/v1/admin/invite-codes", headers=_bearer(admin.id))
        assert resp.status_code == 200
        items = {item["code"]: item for item in resp.json()["items"]}
        assert items["ST-ACTIVO"]["status"] == "active"
        assert items["ST-ACTIVO"]["remaining"] == 2
        assert items["ST-LLENO"]["status"] == "exhausted"
        assert items["ST-LLENO"]["remaining"] == 0
        assert items["ST-VENCIDO"]["status"] == "expired"
        assert items["ST-BAJA"]["status"] == "inactive"
    finally:
        app.dependency_overrides.clear()


async def test_admin_invites_401_sin_admin(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session, is_admin=False)
    headers = _bearer(user.id)
    client = _client_for(db_session)
    try:
        async with client:
            listed = await client.get("/v1/admin/invite-codes", headers=headers)
            created = await client.post(
                "/v1/admin/invite-codes", json={"max_uses": 1}, headers=headers
            )
            deleted = await client.delete(f"/v1/admin/invite-codes/{uuid.uuid4()}", headers=headers)
        assert listed.status_code == 401
        assert created.status_code == 401
        assert deleted.status_code == 401
    finally:
        app.dependency_overrides.clear()
