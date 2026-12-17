"""Tests E2E de ``DELETE /v1/users/me`` (borrado de la cuenta) contra Postgres.

``integration`` (tocan la DB de tests dedicada vía ``db_session``): el endpoint
COMMITEA, y el savepoint del fixture revierte todo al final. Mismo patrón que
``test_users_export.py``: ``ASGITransport`` contra la app real, ``get_db`` overrideado y
los Fake de embedder/reranker en los stores de memoria. Datos sintéticos.

Lo que fija y el unit (``test_users_delete_unit.py``) no puede: que la cascada de la base
borra TODAS las tablas que cuelgan de ``users`` (incluido ``audit_log``, cuyo trigger solo
bloquea UPDATE, y la FK ``SET NULL`` de ``semantic_memory.source_session_id``, que corre
en la misma cascada), que no toca nada de otro usuario, y que las OTRAS sesiones de la
cuenta mueren con ella: su access vigente da 401 de inmediato (marca ``revoke_user``) y,
con Redis caído, su refresh igual da 401 porque el ``sub`` ya no tiene fila.

Los conteos van con ``SELECT count(*)`` por tabla, nunca con ``session.get`` ni con
atributos de los objetos sembrados (el identity map los devolvería aunque la fila ya no
esté).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, date, datetime

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_token_store
from app.core.security import SID_CLAIM, create_access_token, create_refresh_token, hash_password
from app.core.token_store import InMemoryTokenStore, RedisTokenStore
from app.enums import (
    AuditOperation,
    DevicePlatform,
    GoogleCalendarLinkStatus,
    MemoryLayer,
    Mode,
    SubscriptionStatus,
    TurnRole,
)
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.memory.episodic import EpisodicMemoryStore
from app.memory.procedural import ProceduralMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.models.admin_audit import AdminAudit
from app.models.audit import AuditLog
from app.models.base import Base
from app.models.calendar_event import CalendarEvent
from app.models.conversation_turn import ConversationTurn
from app.models.device_token import DeviceToken
from app.models.google_calendar_link import GoogleCalendarLink
from app.models.llm_usage import LlmUsageDaily
from app.models.memory import EpisodicMemory, ProceduralMemory, SemanticMemory
from app.models.reminder import Reminder
from app.models.session import ChatSession
from app.models.subscription import Subscription
from app.models.task import Task
from app.models.user import User
from app.schemas.calendar_event import EventCreate
from app.schemas.conversation_turn import ConversationTurnCreate
from app.schemas.device import DeviceRegister
from app.schemas.memory import (
    EpisodicMemoryCreate,
    ProceduralMemoryUpsert,
    SemanticMemoryCreate,
)
from app.schemas.reminder import ReminderCreate
from app.schemas.task import TaskCreate
from app.services.calendar import CalendarEventStore
from app.services.devices import DeviceTokenStore
from app.services.reminders import ReminderStore
from app.services.tasks import TaskStore

pytestmark = pytest.mark.integration

_PASSWORD = "contrasena-sintetica-42"
_PASSWORD_HASH = hash_password(_PASSWORD)

# Cada tabla que cuelga de ``users`` con la columna que la ata al usuario. Si se suma una
# tabla con FK a ``users``, va acá (y su fila en ``_seed_account``).
_CHILD_TABLES = (
    (ChatSession, ChatSession.user_id),
    (ConversationTurn, ConversationTurn.user_id),
    (SemanticMemory, SemanticMemory.user_id),
    (EpisodicMemory, EpisodicMemory.user_id),
    (ProceduralMemory, ProceduralMemory.user_id),
    (AuditLog, AuditLog.user_id),
    (CalendarEvent, CalendarEvent.user_id),
    (Task, Task.user_id),
    (Reminder, Reminder.user_id),
    (DeviceToken, DeviceToken.user_id),
    (AdminAudit, AdminAudit.admin_id),
    (LlmUsageDaily, LlmUsageDaily.user_id),
    (GoogleCalendarLink, GoogleCalendarLink.user_id),
    (Subscription, Subscription.user_id),
)


async def _seed_user(session: AsyncSession, *, tag: str) -> User:
    user = User(
        email=f"{tag}-{uuid.uuid4().hex[:8]}@example.com",
        password_hash=_PASSWORD_HASH,
        display_name=f"Persona {tag}",
    )
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _seed_account(session: AsyncSession, user: User, *, tag: str) -> None:
    """Al menos una fila en CADA tabla de ``_CHILD_TABLES`` para ``user``."""
    embedder, reranker = FakeEmbeddingClient(), FakeReranker()

    cs = ChatSession(user_id=user.id, mode=Mode.ESTUDIO)
    session.add(cs)
    await session.flush()
    await session.refresh(cs)
    await ConversationTurnStore(session, user.id).add(
        ConversationTurnCreate(
            session_id=cs.id, role=TurnRole.USER, content=f"pregunta de {tag}", seq=0
        )
    )
    # ``source_session_id`` es ``ON DELETE SET NULL``: se ejerce dentro de la cascada.
    await SemanticMemoryStore(session, user.id, embedder, reranker).add(
        SemanticMemoryCreate(content=f"hecho semantico de {tag}", source_session_id=cs.id)
    )
    await EpisodicMemoryStore(session, user.id, embedder, reranker).add(
        EpisodicMemoryCreate(
            session_id=cs.id,
            summary=f"resumen de {tag}",
            occurred_at=datetime(2026, 11, 20, 12, 0, tzinfo=UTC),
        )
    )
    await ProceduralMemoryStore(session, user.id).upsert(
        ProceduralMemoryUpsert(key=f"pref.{tag}", value={"tag": tag})
    )
    session.add(
        AuditLog(
            user_id=user.id,
            operation=AuditOperation.WRITE,
            target_layer=MemoryLayer.SEMANTIC,
            target_id=uuid.uuid4(),
            origin_mode=Mode.ESTUDIO,
            origin_tool="memory.add",
            record_hash="a" * 64,  # sha256 hex válido, sin contenido de usuario
            sensitive=False,
        )
    )
    session.add(AdminAudit(admin_id=user.id, action="playground.run", meta={}))
    # Solo contadores y el id del modelo (tope diario del chat).
    session.add(
        LlmUsageDaily(
            user_id=user.id,
            day=date(2026, 12, 1),
            model="modelo-sintetico",
            prompt_tokens=120,
            completion_tokens=30,
            calls=1,
            unknown_calls=0,
        )
    )
    await CalendarEventStore(session, user.id).add_event(
        EventCreate(
            title=f"evento de {tag}",
            start_at=datetime(2026, 12, 1, 15, 0, tzinfo=UTC),
            duration_min=30,
        )
    )
    await TaskStore(session, user.id).create_task(TaskCreate(title=f"tarea de {tag}"))
    await ReminderStore(session, user.id).add_reminder(
        ReminderCreate(
            text=f"recordatorio de {tag}", remind_at=datetime(2026, 12, 2, 9, 0, tzinfo=UTC)
        )
    )
    await DeviceTokenStore(session, user.id).register(
        DeviceRegister(
            platform=DevicePlatform.ANDROID, token=f"push-token-sintetico-{uuid.uuid4().hex}"
        )
    )
    # Conexión con Google Calendar (ADR-041): solo el blob cifrado sintético, sin token real.
    session.add(
        GoogleCalendarLink(
            user_id=user.id,
            refresh_token_enc=b"blob-sintetico-sin-token-real",
            status=GoogleCalendarLinkStatus.CONNECTED,
            connected_at=datetime(2026, 12, 3, 9, 0, tzinfo=UTC),
        )
    )
    # Suscripción a Premium (ADR-043): sin mail ni monto; el id del proveedor es sintético.
    session.add(
        # Ya dada de baja: la baja en Mercado Pago antes de borrar se prueba en
        # ``test_billing_integration.py``; acá solo importa que la fila cae en cascada.
        Subscription(
            user_id=user.id,
            provider_id=f"pre-{tag}-{uuid.uuid4().hex[:8]}",
            status=SubscriptionStatus.CANCELLED,
        )
    )
    await session.flush()


async def _counts(session: AsyncSession, user_id: uuid.UUID) -> dict[str, int]:
    """``{tabla: filas del user}`` para ``users`` y cada tabla hija, contadas en la DB."""
    out = {
        "users": await session.scalar(
            select(func.count()).select_from(User).where(User.id == user_id)
        )
        or 0
    }
    for model, column in _CHILD_TABLES:
        out[model.__tablename__] = (
            await session.scalar(select(func.count()).select_from(model).where(column == user_id))
            or 0
        )
    return out


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def _delete(db_session: AsyncSession, user_id: uuid.UUID, *, password: str) -> httpx.Response:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.request(
                "DELETE", "/v1/users/me", headers=_bearer(user_id), json={"password": password}
            )
    finally:
        app.dependency_overrides.clear()


def test_la_lista_cubre_toda_tabla_que_cuelga_de_users() -> None:
    """Una tabla nueva con FK a ``users`` tiene que sumarse a ``_CHILD_TABLES`` (y al seed)."""
    referencing = {
        table.name
        for table in Base.metadata.tables.values()
        if any(fk.column.table.name == "users" for fk in table.foreign_keys)
    }
    assert referencing == {model.__tablename__ for model, _ in _CHILD_TABLES}
    # Y todas borran en cascada: si alguna dejara de hacerlo, el DELETE fallaría o dejaría
    # filas colgadas.
    for model, column in _CHILD_TABLES:
        [fk] = list(column.property.columns[0].foreign_keys)
        assert fk.ondelete == "CASCADE", model.__tablename__


async def test_borra_todo_lo_del_user_y_nada_del_otro(db_session: AsyncSession) -> None:
    user_a = await _seed_user(db_session, tag="A")
    user_b = await _seed_user(db_session, tag="B")
    # Ids a locales ANTES del DELETE: después los objetos ORM no son fuente de verdad.
    a_id, b_id = user_a.id, user_b.id
    await _seed_account(db_session, user_a, tag="A")
    await _seed_account(db_session, user_b, tag="B")

    before_a = await _counts(db_session, a_id)
    before_b = await _counts(db_session, b_id)
    # El seed cubre todas las tablas (si no, el "todo en 0" de abajo no probaría nada).
    assert all(n >= 1 for n in before_a.values()), before_a
    assert all(n >= 1 for n in before_b.values()), before_b

    resp = await _delete(db_session, a_id, password=_PASSWORD)

    assert resp.status_code == 204
    after_a = await _counts(db_session, a_id)
    assert after_a == dict.fromkeys(after_a, 0)
    assert await _counts(db_session, b_id) == before_b


async def test_contrasena_mal_no_borra_nada(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session, tag="M")
    user_id = user.id
    await _seed_account(db_session, user, tag="M")
    before = await _counts(db_session, user_id)

    resp = await _delete(db_session, user_id, password="otra-cosa-123")

    assert resp.status_code == 403
    assert await _counts(db_session, user_id) == before


async def test_otra_sesion_no_puede_refrescar_despues_del_borrado(
    db_session: AsyncSession,
) -> None:
    """La cuenta se borra desde la sesión A: el refresh de la sesión B ya no rota (401)."""
    user = await _seed_user(db_session, tag="R")
    user_id = user.id
    other_refresh = create_refresh_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Antes del borrado, la otra sesión rota normal.
            before = await client.post("/v1/auth/refresh", json={"refresh_token": other_refresh})
            assert before.status_code == 200
            other_refresh = before.json()["refresh_token"]

            deleted = await client.request(
                "DELETE",
                "/v1/users/me",
                headers=_bearer(user_id),
                json={"password": _PASSWORD},
            )
            after = await client.post("/v1/auth/refresh", json={"refresh_token": other_refresh})
    finally:
        app.dependency_overrides.clear()

    assert deleted.status_code == 204
    assert after.status_code == 401
    assert "access_token" not in after.text


async def test_otra_sesion_con_access_vigente_da_401_despues_del_borrado(
    db_session: AsyncSession,
) -> None:
    """La cuenta se borra desde la sesión A: el access vigente de la sesión B da 401 YA.

    El access de B nunca pasó por el DELETE (otro ``sid``, otro ``jti``): lo corta la
    marca de usuario que lee ``get_current_claims``, sin esperar a que venza su TTL.

    La aserción que prueba la revocación es la del listado (``GET /v1/tasks``): no lee
    ``users``, así que sin la marca daría 200 con la lista vacía. La de ``/v1/auth/me``
    no discrimina (sin la marca igual da 401 porque la fila ya no está) y la del insert
    solo distingue 401 de un 500 por la FK.
    """
    user = await _seed_user(db_session, tag="S")
    user_id = user.id
    other = {
        "Authorization": "Bearer "
        + create_access_token(str(user_id), {SID_CLAIM: uuid.uuid4().hex})
    }
    store = InMemoryTokenStore()

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            before = await client.get("/v1/auth/me", headers=other)
            listing_before = await client.get("/v1/tasks", headers=other)
            deleted = await client.request(
                "DELETE",
                "/v1/users/me",
                headers=_bearer(user_id),
                json={"password": _PASSWORD},
            )
            # La que discrimina: un listado que no lee ``users``.
            listing_after = await client.get("/v1/tasks", headers=other)
            # No discrimina (la fila ya no está): queda como contexto.
            after = await client.get("/v1/auth/me", headers=other)
            # Un endpoint que inserta con ese user_id ya no llega a la DB (antes daba 500
            # por la FK a users): el 401 sale de la dependencia de auth.
            insert = await client.post(
                "/v1/reminders",
                headers=other,
                json={"text": "recordatorio sintetico", "remind_at": "2026-12-02T09:00:00Z"},
            )
    finally:
        app.dependency_overrides.clear()

    assert before.status_code == 200
    assert listing_before.status_code == 200
    assert deleted.status_code == 204
    assert listing_after.status_code == 401
    assert after.status_code == 401
    assert insert.status_code == 401


class _BoomRedisClient:
    """Redis caído: toda llamada explota y el ``RedisTokenStore`` degrada a fail-open."""

    async def set(self, *a: object, **k: object) -> None:
        raise RuntimeError("redis down")

    async def get(self, *a: object) -> object:
        raise RuntimeError("redis down")

    async def exists(self, *a: object) -> int:
        raise RuntimeError("redis down")

    async def mget(self, *a: object) -> list[object]:
        raise RuntimeError("redis down")

    async def eval(self, *a: object, **k: object) -> int:
        raise RuntimeError("redis down")

    async def delete(self, *a: object) -> None:
        raise RuntimeError("redis down")


async def test_con_redis_caido_el_refresh_de_otra_sesion_igual_da_401(
    db_session: AsyncSession,
) -> None:
    """Ventana conocida: sin Redis la marca no existe, pero la DB frena el refresh.

    Con Redis caído (fail-open) el access de la sesión B sigue valiendo hasta su ``exp``
    (no hay dónde leer la marca), pero su refresh da 401 porque el ``sub`` ya no tiene
    fila: la sesión no se renueva.
    """
    user = await _seed_user(db_session, tag="D")
    user_id = user.id
    other_sid = uuid.uuid4().hex
    other = {"Authorization": "Bearer " + create_access_token(str(user_id), {SID_CLAIM: other_sid})}
    other_refresh = create_refresh_token(str(user_id), {SID_CLAIM: other_sid})
    store = RedisTokenStore(_BoomRedisClient())

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            deleted = await client.request(
                "DELETE",
                "/v1/users/me",
                headers=_bearer(user_id),
                json={"password": _PASSWORD},
            )
            me = await client.get("/v1/auth/me", headers=other)
            rotation = await client.post("/v1/auth/refresh", json={"refresh_token": other_refresh})
    finally:
        app.dependency_overrides.clear()

    assert deleted.status_code == 204
    # /v1/auth/me también lee la fila: la identidad caduca da 401 aunque el token pase.
    assert me.status_code == 401
    assert rotation.status_code == 401
    assert "access_token" not in rotation.text
