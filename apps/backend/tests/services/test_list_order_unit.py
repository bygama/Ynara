"""Orden total de los listados paginados, sin DB (UNIT).

``GET /v1/events``, ``/v1/tasks``, ``/v1/reminders``, ``/v1/sessions``,
``/v1/memory``, ``/v1/admin/audit`` y ``/v1/admin/people`` paginan con ``limit``/``offset``. Si el
``ORDER BY`` no es total (dos filas empatan en la hora), la DB puede devolver las
empatadas en cualquier orden en cada request, y una página siguiente saltea o repite
una fila. Los tests de integración lo prueban con filas empatadas en Postgres; estos
corren en el run default y miran el SQL compilado: el último criterio tiene que ser
el ``id``.

La sesión es un doble que solo registra el statement: no simula filas ni
reemplaza a la DB en ningún comportamiento (eso lo prueban los de integración).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.dialects import postgresql

from app.core.deps import get_db, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.main import app
from app.memory.episodic import EpisodicMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.services.admin_metrics import AdminMetricsService
from app.services.admin_people import AdminPeopleService
from app.services.calendar import CalendarEventStore
from app.services.reminders import ReminderStore
from app.services.tasks import TaskStore


def _fake_session() -> MagicMock:
    """Una ``AsyncSession`` doble: ``execute`` registra el statement y no trae filas."""
    result = MagicMock()
    result.scalars.return_value.all.return_value = []
    result.all.return_value = []
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    session.scalar = AsyncMock(return_value=0)
    return session


def _order_by(session: MagicMock) -> str:
    """El ``ORDER BY`` del único SELECT que recibió ``session.execute``."""
    [call] = session.execute.await_args_list
    sql = str(call.args[0].compile(dialect=postgresql.dialect()))
    clause = sql.split(" ORDER BY ", 1)[1]
    return clause.split(" LIMIT ", 1)[0].strip()


@pytest.mark.asyncio
async def test_eventos_desempatan_por_id() -> None:
    session = _fake_session()
    await CalendarEventStore(session, uuid.uuid4()).list_all(limit=2, offset=2)
    assert _order_by(session) == "calendar_events.start_at ASC, calendar_events.id ASC"


@pytest.mark.asyncio
async def test_recordatorios_desempatan_por_id() -> None:
    session = _fake_session()
    await ReminderStore(session, uuid.uuid4()).list_all(limit=2, offset=2)
    assert _order_by(session) == "reminders.remind_at ASC, reminders.id ASC"


@pytest.mark.asyncio
async def test_tareas_desempatan_por_id() -> None:
    """Primero el orden a mano. Las que no tienen horario empatan: el ``id`` cierra el orden."""
    session = _fake_session()
    await TaskStore(session, uuid.uuid4()).list_tasks(limit=2, offset=2)
    assert _order_by(session).endswith(
        "tasks.position ASC NULLS LAST, tasks.scheduled_at ASC NULLS LAST, tasks.id ASC"
    )
    # Es la lista que lee el chat.
    assert "completed_at" not in _order_by(session)


@pytest.mark.asyncio
async def test_el_tablero_trae_primero_lo_ultimo_que_se_completo() -> None:
    """``GET /v1/tasks``: las hechas de hoy entran aunque haya muchas viejas."""
    session = _fake_session()

    async def _override_db() -> AsyncIterator[Any]:
        yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: InMemoryTokenStore()
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get(
                "/v1/tasks",
                headers={"Authorization": f"Bearer {create_access_token(str(uuid.uuid4()))}"},
            )
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 200
    order = _order_by(session)
    assert order.endswith(
        "THEN tasks.completed_at END DESC NULLS LAST, tasks.position ASC NULLS LAST, "
        "tasks.scheduled_at ASC NULLS LAST, tasks.id ASC"
    )
    # Solo entre las hechas: la fecha de una pendiente no cuenta.
    assert "CASE WHEN (tasks.status = " in order


@pytest.mark.asyncio
async def test_sesiones_desempatan_por_id() -> None:
    """``GET /v1/sessions``: la más reciente primero y, si empatan, por ``id``."""
    session = _fake_session()

    async def _override_db() -> AsyncIterator[Any]:
        yield session

    user_id = uuid.uuid4()
    app.dependency_overrides[get_db] = _override_db
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get(
                "/v1/sessions?limit=2&offset=2",
                headers={"Authorization": f"Bearer {create_access_token(str(user_id))}"},
            )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    assert _order_by(session) == "sessions.started_at DESC, sessions.id ASC"


@pytest.mark.asyncio
async def test_audit_de_admin_desempata_por_id() -> None:
    """``GET /v1/admin/audit``: el más reciente primero y, si empatan, por ``id``."""
    session = _fake_session()
    await AdminMetricsService(session).audit(
        range_id="7d",
        operation=None,
        target_layer=None,
        origin_mode=None,
        origin_model_id=None,
        sensitive=None,
        limit=2,
        offset=2,
    )
    assert _order_by(session) == "audit_log.created_at DESC, audit_log.id ASC"


@pytest.mark.asyncio
async def test_personas_de_admin_desempatan_por_id() -> None:
    """``GET /v1/admin/people``: quien habló último, los que nunca al final, y por ``id``."""
    session = _fake_session()
    await AdminPeopleService(session).page(
        admin_id=uuid.uuid4(), range_id="7d", limit=2, offset=2, team_ids=[]
    )
    assert _order_by(session).endswith(" DESC NULLS LAST, users.id ASC")


@pytest.mark.asyncio
async def test_hechos_de_memoria_desempatan_por_id() -> None:
    """``GET /v1/memory`` (capa semántica): el más reciente primero y, si empatan, por ``id``."""
    session = _fake_session()
    store = SemanticMemoryStore(session, uuid.uuid4(), FakeEmbeddingClient(), FakeReranker())
    await store.list_all(limit=2, offset=2)
    assert _order_by(session) == "semantic_memory.created_at DESC, semantic_memory.id ASC"


@pytest.mark.asyncio
async def test_momentos_de_memoria_desempatan_por_id() -> None:
    """``GET /v1/memory`` (capa episódica): el más reciente primero y, si empatan, por ``id``."""
    session = _fake_session()
    store = EpisodicMemoryStore(session, uuid.uuid4(), FakeEmbeddingClient(), FakeReranker())
    await store.list_all(limit=2, offset=2)
    assert _order_by(session) == "episodic_memory.created_at DESC, episodic_memory.id ASC"
