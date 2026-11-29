"""Tests E2E de ``GET /v1/users/me/export`` (export completo de la cuenta).

Todos son ``integration`` (tocan la DB de tests dedicada vía ``db_session``). Mismo
patrón que ``test_memory.py``: ``ASGITransport`` contra la app real, ``get_db``
overrideado al ``db_session`` del fixture y los Fake de embedder/reranker inyectados a
mano (el lifespan no corre). Todo se siembra con los stores reales, así el cifrado de la
memoria y de los turnos hace el round-trip completo. Datos sintéticos.

Cubre:
1. Trae todo lo del user: perfil, memoria, sesiones, turnos vivos descifrados, agenda,
   tareas, recordatorios y dispositivos, con el header de descarga.
2. Nada de otro user (aislamiento en cada bloque).
3. Sin campos secretos: ni ``password_hash`` ni ``is_admin`` ni el token de push ni
   bytes cifrados.
4. Turnos ya purgados: la sesión sigue en ``sessions`` y ``turns`` viene vacío.
5. Sin token → 401; identidad caduca → 401.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_embedder, get_reranker
from app.core.security import create_access_token
from app.enums import DevicePlatform, Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.main import app
from app.memory.conversation_turns import ConversationTurnStore
from app.memory.procedural import ProceduralMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.calendar_event import EventCreate
from app.schemas.conversation_turn import ConversationTurnCreate
from app.schemas.device import DeviceRegister
from app.schemas.memory import ProceduralMemoryUpsert, SemanticMemoryCreate
from app.schemas.reminder import ReminderCreate
from app.schemas.task import TaskCreate
from app.services.calendar import CalendarEventStore
from app.services.devices import DeviceTokenStore
from app.services.reminders import ReminderStore
from app.services.tasks import TaskStore

pytestmark = pytest.mark.integration

_PASSWORD_HASH = "$2b$12$hash-sintetico-que-nunca-debe-salir-del-backend"


async def _seed_user(session: AsyncSession, *, tag: str) -> User:
    user = User(
        email=f"{tag}-{uuid.uuid4().hex[:8]}@example.com",
        password_hash=_PASSWORD_HASH,
        display_name=f"Persona {tag}",
        is_admin=True,
    )
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _seed_account(session: AsyncSession, user: User, *, tag: str) -> dict[str, object]:
    """Siembra un poco de todo para ``user``; devuelve lo que el test va a buscar."""
    embedder, reranker = FakeEmbeddingClient(), FakeReranker()

    sem = await SemanticMemoryStore(session, user.id, embedder, reranker).add(
        SemanticMemoryCreate(content=f"hecho semantico de {tag}")
    )
    await ProceduralMemoryStore(session, user.id).upsert(
        ProceduralMemoryUpsert(key=f"pref.{tag}", value={"tag": tag})
    )

    cs = ChatSession(user_id=user.id, mode=Mode.ESTUDIO)
    session.add(cs)
    await session.flush()
    await session.refresh(cs)
    turns = ConversationTurnStore(session, user.id)
    await turns.add(
        ConversationTurnCreate(
            session_id=cs.id, role=TurnRole.USER, content=f"pregunta de {tag}", seq=0
        )
    )
    await turns.add(
        ConversationTurnCreate(
            session_id=cs.id, role=TurnRole.MODEL, content=f"respuesta para {tag}", seq=1
        )
    )

    event = await CalendarEventStore(session, user.id).add_event(
        EventCreate(
            title=f"evento de {tag}",
            start_at=datetime(2026, 12, 1, 15, 0, tzinfo=UTC),
            duration_min=30,
        )
    )
    task = await TaskStore(session, user.id).create_task(TaskCreate(title=f"tarea de {tag}"))
    reminder = await ReminderStore(session, user.id).add_reminder(
        ReminderCreate(
            text=f"recordatorio de {tag}", remind_at=datetime(2026, 12, 2, 9, 0, tzinfo=UTC)
        )
    )
    push_token = f"push-token-sintetico-{tag}-{uuid.uuid4().hex}"
    device, _ = await DeviceTokenStore(session, user.id).register(
        DeviceRegister(platform=DevicePlatform.ANDROID, token=push_token)
    )
    await session.flush()
    return {
        "semantic_id": str(sem.id),
        "session_id": str(cs.id),
        "event_id": event["id"],
        "task_id": task["id"],
        "reminder_id": reminder["id"],
        "device_id": device["id"],
        "push_token": push_token,
    }


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def _client(db_session: AsyncSession) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_embedder] = lambda: FakeEmbeddingClient()
    app.dependency_overrides[get_reranker] = lambda: FakeReranker()
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_export_trae_todo_lo_del_user(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session, tag="A")
    refs = await _seed_account(db_session, user, tag="A")

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export", headers=_bearer(user.id))
            memory_resp = await client.get("/v1/memory/export", headers=_bearer(user.id))
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    assert resp.headers["content-disposition"] == 'attachment; filename="ynara-account-export.json"'
    assert resp.headers["cache-control"] == "no-store"
    assert memory_resp.headers["cache-control"] == "no-store"
    # El bloque memory es el mismo contrato que GET /v1/memory/export (sin la hora).
    assert memory_resp.status_code == 200
    account_memory = {k: v for k, v in resp.json()["memory"].items() if k != "exported_at"}
    memory_only = {k: v for k, v in memory_resp.json().items() if k != "exported_at"}
    assert account_memory == memory_only
    body = resp.json()
    assert body["version"] == 1
    assert body["profile"]["id"] == str(user.id)
    assert body["profile"]["display_name"] == "Persona A"
    assert [s["content"] for s in body["memory"]["semantic"]] == ["hecho semantico de A"]
    assert [p["key"] for p in body["memory"]["procedural"]] == ["pref.A"]
    assert [s["id"] for s in body["sessions"]] == [refs["session_id"]]
    assert body["sessions"][0]["mode"] == "estudio"
    assert [(t["seq"], t["role"], t["content"]) for t in body["turns"]] == [
        (0, "user", "pregunta de A"),
        (1, "model", "respuesta para A"),
    ]
    assert [e["id"] for e in body["events"]] == [refs["event_id"]]
    assert [t["id"] for t in body["tasks"]] == [refs["task_id"]]
    assert [r["id"] for r in body["reminders"]] == [refs["reminder_id"]]
    assert [d["id"] for d in body["devices"]] == [refs["device_id"]]


async def test_export_nada_de_otro_user(db_session: AsyncSession) -> None:
    user_a = await _seed_user(db_session, tag="A")
    user_b = await _seed_user(db_session, tag="B")
    await _seed_account(db_session, user_a, tag="A")
    refs_b = await _seed_account(db_session, user_b, tag="B")

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export", headers=_bearer(user_a.id))
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    text = resp.text
    assert str(user_b.id) not in text
    for value in refs_b.values():
        assert str(value) not in text
    for marker in ("de B", "para B", "pref.B", "Persona B"):
        assert marker not in text


async def test_export_sin_campos_secretos(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session, tag="S")
    refs = await _seed_account(db_session, user, tag="S")

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export", headers=_bearer(user.id))
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    body = resp.json()
    assert _PASSWORD_HASH not in resp.text
    assert str(refs["push_token"]) not in resp.text
    assert "password_hash" not in body["profile"]
    assert "is_admin" not in body["profile"]
    assert all(set(d) == {"id", "platform", "last_seen_at"} for d in body["devices"])
    assert all("updated_at" not in t and "user_id" not in t for t in body["turns"])
    # Ningún blob cifrado crudo se coló como string de bytes.
    assert "\\x" not in resp.text


async def test_export_turnos_purgados(db_session: AsyncSession) -> None:
    """Tras consolidar (turnos purgados) la sesión sigue y ``turns`` viene vacío."""
    user = await _seed_user(db_session, tag="P")
    refs = await _seed_account(db_session, user, tag="P")
    await ConversationTurnStore(db_session, user.id).purge_session(
        uuid.UUID(str(refs["session_id"]))
    )

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export", headers=_bearer(user.id))
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    body = resp.json()
    assert [s["id"] for s in body["sessions"]] == [refs["session_id"]]
    assert body["turns"] == []


async def test_export_sin_token_401(db_session: AsyncSession) -> None:
    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export")
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 401


async def test_export_identidad_caduca_401(db_session: AsyncSession) -> None:
    """Token válido de un ``sub`` sin fila → 401 (re-autenticarse), nunca 404."""
    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/users/me/export", headers=_bearer(uuid.uuid4()))
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 401
