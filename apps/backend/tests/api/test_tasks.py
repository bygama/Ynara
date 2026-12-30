"""Tests E2E del CRUD de ``/v1/tasks`` (dominio TAREAS, Fase D1).

Todos son ``integration`` (tocan la DB de tests dedicada vía ``db_session``). El
patrón es el de ``test_events.py``:

- ``httpx.AsyncClient`` + ``ASGITransport(app=app)`` golpea la app real.
- ``app.dependency_overrides[get_db]`` cede el ``db_session`` del fixture, así el
  endpoint lee/escribe la MISMA sesión donde el test sembró.

El CRUD NO toca LLM ni Redis, así que NO se overridean los clientes Fake: solo se
necesita el override de ``get_db``. El fixture ``db_session`` usa el patrón savepoint.

Cubre el spec (aislamiento es el test CLAVE):
1. ``GET /tasks`` del user A → solo SUS tareas, ``total`` correcto, pending primero.
2. ``PATCH /tasks/{id}`` togglea status → devuelve el ``TaskOut`` actualizado; y es
   parcial (``title``, ``scheduled_at``, ``mode``, ``priority``).
3. AISLAMIENTO: patch/delete de una tarea ajena → 404 (sin oráculo) == inexistente.
4. sin token → 401.
5. validación de body (status inválido / vacío / extra / null) → 422.
7. ``POST /tasks`` («Sumar un pendiente») → 201 con el ``TaskOut``, sin dedupe.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import datetime

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import create_access_token
from app.enums import Mode, TaskPriority, TaskStatus
from app.main import app
from app.models.task import Task
from app.models.user import User
from app.schemas.task import TaskCreate
from app.services.tasks import TaskStore

pytestmark = pytest.mark.integration

# Las claves del ``TaskOut`` del wire: sin user_id / created_at / updated_at, ni ``created``.
_TASK_KEYS = {
    "id",
    "title",
    "status",
    "scheduled_at",
    "duration_min",
    "mode",
    "priority",
    "completed_at",
    "position",
}


# ---------------------------------------------------------------------------
# Helpers de siembra (flush, NO commit — el savepoint del fixture limpia)
# ---------------------------------------------------------------------------


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _seed_task(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    title: str = "Tarea",
    status: TaskStatus = TaskStatus.PENDING,
    scheduled_at: str | None = None,
    duration_min: int | None = None,
) -> Task:
    task = Task(
        user_id=user_id,
        title=title,
        status=status,
        scheduled_at=datetime.fromisoformat(scheduled_at) if scheduled_at else None,
        duration_min=duration_min,
    )
    session.add(task)
    await session.flush()
    await session.refresh(task)
    return task


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


async def _client(db_session: AsyncSession) -> httpx.AsyncClient:
    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    transport = ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


# ---------------------------------------------------------------------------
# 1. GET /tasks del user A → solo SUS tareas, total correcto, pending primero
# ---------------------------------------------------------------------------


async def test_list_tasks_only_own_ordered(db_session: AsyncSession) -> None:
    """Lista solo las tareas de A, ``total`` == 3, pending primero + scheduled asc."""
    user_a = await _seed_user(db_session)
    user_b = await _seed_user(db_session)
    # done (debe ir al final pese a horario temprano).
    t_done = await _seed_task(
        db_session,
        user_id=user_a.id,
        title="Hecha",
        status=TaskStatus.DONE,
        scheduled_at="2026-06-22T06:00:00+00:00",
    )
    t_late = await _seed_task(
        db_session, user_id=user_a.id, title="Tarde", scheduled_at="2026-06-22T18:00:00+00:00"
    )
    t_early = await _seed_task(
        db_session, user_id=user_a.id, title="Temprano", scheduled_at="2026-06-22T08:00:00+00:00"
    )
    # 1 tarea de B: NO debe aparecer.
    t_b = await _seed_task(db_session, user_id=user_b.id, title="De B")

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/tasks", headers=_bearer(user_a.id))

        assert resp.status_code == 200
        body = resp.json()
        assert set(body.keys()) == {"items", "total"}

        # total = conteo del user A (3), no cuenta el de B.
        assert body["total"] == 3
        ids = [it["id"] for it in body["items"]]
        assert len(ids) == 3
        assert str(t_b.id) not in ids  # aislamiento: nada de B.

        # pending primero (Temprano, Tarde por scheduled asc), done al final.
        assert ids == [str(t_early.id), str(t_late.id), str(t_done.id)]

        # TaskOut NO expone user_id / created_at / updated_at.
        item = body["items"][0]
        assert set(item.keys()) == _TASK_KEYS
    finally:
        app.dependency_overrides.clear()


async def test_list_tasks_empty(db_session: AsyncSession) -> None:
    """Un user sin tareas → 200 con ``{items: [], total: 0}``."""
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/tasks", headers=_bearer(user.id))

        assert resp.status_code == 200
        assert resp.json() == {"items": [], "total": 0}
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 1b. Paginación (API-002): limit acota la query, total sigue completo
# ---------------------------------------------------------------------------


async def _seed_three_pending(db_session: AsyncSession, user_id: uuid.UUID) -> None:
    """Siembra 3 tareas pending a horas 8/10/12 (orden estable scheduled asc)."""
    for hour in (8, 10, 12):
        await _seed_task(
            db_session,
            user_id=user_id,
            title=f"T{hour}",
            scheduled_at=f"2026-06-22T{hour:02d}:00:00+00:00",
        )


async def test_list_tasks_respects_limit(db_session: AsyncSession) -> None:
    """``?limit=2`` devuelve 2 items pero ``total`` sigue siendo el conteo completo."""
    user = await _seed_user(db_session)
    await _seed_three_pending(db_session, user.id)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get("/v1/tasks?limit=2", headers=_bearer(user.id))

        assert resp.status_code == 200
        body = resp.json()
        assert len(body["items"]) == 2
        assert body["total"] == 3  # total = conteo del user, NO el largo de la página
        # primeras 2 por scheduled asc.
        assert [it["title"] for it in body["items"]] == ["T8", "T10"]
    finally:
        app.dependency_overrides.clear()


async def test_list_tasks_offset_paginates_without_overlap(db_session: AsyncSession) -> None:
    """``limit``+``offset`` pagina con el mismo orden estable, sin solapar páginas."""
    user = await _seed_user(db_session)
    await _seed_three_pending(db_session, user.id)

    client = await _client(db_session)
    try:
        async with client:
            page1 = (
                await client.get("/v1/tasks?limit=2&offset=0", headers=_bearer(user.id))
            ).json()
            page2 = (
                await client.get("/v1/tasks?limit=2&offset=2", headers=_bearer(user.id))
            ).json()

        assert [it["title"] for it in page1["items"]] == ["T8", "T10"]
        assert [it["title"] for it in page2["items"]] == ["T12"]
        ids1 = {it["id"] for it in page1["items"]}
        ids2 = {it["id"] for it in page2["items"]}
        assert ids1.isdisjoint(ids2)  # páginas sucesivas no se solapan
        assert page1["total"] == page2["total"] == 3
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1"])
async def test_list_tasks_pagination_out_of_range_422(db_session: AsyncSession, query: str) -> None:
    """``limit`` fuera de ``[1, 200]`` u ``offset`` negativo → 422 (FastAPI valida)."""
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.get(f"/v1/tasks?{query}", headers=_bearer(user.id))
        assert resp.status_code == 422
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 2. PATCH /tasks/{id} togglea status → devuelve el TaskOut actualizado
# ---------------------------------------------------------------------------


async def test_patch_task_toggles_to_done(db_session: AsyncSession) -> None:
    """PATCH con status=done → 200 con el TaskOut actualizado; user_id no se filtra."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id, status=TaskStatus.PENDING)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(user.id),
                json={"status": "done"},
            )

        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == TaskStatus.DONE.value
        assert body["id"] == str(task.id)
        # PATCH devuelve el TaskOut SOLO (no el envelope items/total).
        assert set(body.keys()) == _TASK_KEYS
        assert "user_id" not in body
        assert str(user.id) not in resp.text

        # Persistido.
        await db_session.refresh(task)
        assert task.status == TaskStatus.DONE
    finally:
        app.dependency_overrides.clear()


async def test_patch_task_reopens_to_pending(db_session: AsyncSession) -> None:
    """PATCH con status=pending re-abre una tarea done (toggle inverso)."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id, status=TaskStatus.DONE)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(user.id),
                json={"status": "pending"},
            )

        assert resp.status_code == 200
        assert resp.json()["status"] == TaskStatus.PENDING.value
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 3. AISLAMIENTO: patch de tarea ajena → 404 (sin oráculo) == inexistente
# ---------------------------------------------------------------------------


async def test_patch_other_users_task_404_no_oracle(db_session: AsyncSession) -> None:
    """PATCH de una tarea de otro user → 404, sin mutar la fila del owner."""
    owner = await _seed_user(db_session)
    intruder = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=owner.id, status=TaskStatus.PENDING)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(intruder.id),
                json={"status": "done"},
            )

        assert resp.status_code == 404
        assert resp.json()["detail"] == "tarea no encontrada"
        # No se mutó la tarea del owner.
        await db_session.refresh(task)
        assert task.status == TaskStatus.PENDING
        assert str(owner.id) not in resp.text
    finally:
        app.dependency_overrides.clear()


async def test_patch_other_users_task_fields_404(db_session: AsyncSession) -> None:
    """PATCH parcial (title/mode) de una tarea ajena → el mismo 404, sin tocar la fila."""
    owner = await _seed_user(db_session)
    intruder = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=owner.id, title="Del owner")

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(intruder.id),
                json={"title": "Pisado", "mode": "estudio"},
            )

        assert resp.status_code == 404
        assert resp.json()["detail"] == "tarea no encontrada"
        await db_session.refresh(task)
        assert task.title == "Del owner"
        assert task.mode is None
    finally:
        app.dependency_overrides.clear()


async def test_patch_nonexistent_task_same_404(db_session: AsyncSession) -> None:
    """PATCH de un UUID inexistente → MISMO 404 (status + detail) que el ajeno."""
    user = await _seed_user(db_session)
    nonexistent = uuid.uuid4()

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{nonexistent}",
                headers=_bearer(user.id),
                json={"status": "done"},
            )

        assert resp.status_code == 404
        assert resp.json()["detail"] == "tarea no encontrada"
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 3b. DELETE /tasks/{id} → 204; ajena o inexistente → el MISMO 404
# ---------------------------------------------------------------------------


async def test_delete_task_204(db_session: AsyncSession) -> None:
    """DELETE de una tarea propia → 204 sin body; la fila se borra de la DB."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id)
    task_id = task.id

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.delete(f"/v1/tasks/{task_id}", headers=_bearer(user.id))

        assert resp.status_code == 204
        assert resp.content == b""
        db_session.expire_all()
        assert await db_session.get(Task, task_id) is None
    finally:
        app.dependency_overrides.clear()


async def test_delete_other_users_task_404_no_oracle(db_session: AsyncSession) -> None:
    """DELETE de una tarea de otro user → 404, sin borrar la fila del owner."""
    owner = await _seed_user(db_session)
    intruder = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=owner.id)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.delete(f"/v1/tasks/{task.id}", headers=_bearer(intruder.id))

        assert resp.status_code == 404
        assert resp.json()["detail"] == "tarea no encontrada"
        assert await db_session.get(Task, task.id) is not None
        assert str(owner.id) not in resp.text
    finally:
        app.dependency_overrides.clear()


async def test_delete_nonexistent_task_same_404(db_session: AsyncSession) -> None:
    """DELETE de un UUID inexistente → MISMO 404 (status + detail) que el ajeno."""
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.delete(f"/v1/tasks/{uuid.uuid4()}", headers=_bearer(user.id))

        assert resp.status_code == 404
        assert resp.json()["detail"] == "tarea no encontrada"
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 4. sin token → 401 (todas las rutas)
# ---------------------------------------------------------------------------


async def test_tasks_without_token_401(db_session: AsyncSession) -> None:
    """Sin Authorization header → 401 en list / patch / delete."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id)

    client = await _client(db_session)
    try:
        async with client:
            r_list = await client.get("/v1/tasks")
            r_patch = await client.patch(f"/v1/tasks/{task.id}", json={"status": "done"})
            r_delete = await client.delete(f"/v1/tasks/{task.id}")
        assert r_list.status_code == 401
        assert r_patch.status_code == 401
        assert r_delete.status_code == 401
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 5. validación de body → 422
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_body",
    [
        {},  # sin ningún campo.
        {"status": "garbage"},  # status fuera del enum.
        {"status": "done", "duration_min": 5},  # extra=forbid.
        {"title": None},  # NOT NULL.
        {"priority": "urgente"},  # fuera del enum.
    ],
)
async def test_patch_task_invalid_body_422(
    db_session: AsyncSession, bad_body: dict[str, object]
) -> None:
    """status faltante / inválido / extra → 422."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}", headers=_bearer(user.id), json=bad_body
            )
        assert resp.status_code == 422
    finally:
        app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 6. Idempotencia: FIX 2 — duration_min es parte de la clave de dedup
# ---------------------------------------------------------------------------


async def test_create_task_dedup_includes_duration_min(db_session: AsyncSession) -> None:
    """FIX 2: un retry con duration_min distinto NO devuelve la primera tarea.

    Antes del fix, ``_find_duplicate`` usaba solo ``(user_id, title, scheduled_at)``,
    así que un retry con ``duration_min`` diferente devolvía silenciosamente la primera
    tarea (corrupción silenciosa). Con el fix, la clave incluye ``duration_min`` y el
    segundo create inserta una fila nueva.
    """
    user = await _seed_user(db_session)
    store = TaskStore(db_session, user.id)

    payload_30 = TaskCreate(
        title="Dentista",
        scheduled_at=datetime.fromisoformat("2026-06-22T10:00:00+00:00"),
        duration_min=30,
    )
    payload_60 = TaskCreate(
        title="Dentista",
        scheduled_at=datetime.fromisoformat("2026-06-22T10:00:00+00:00"),
        duration_min=60,
    )

    result_30 = await store.create_task(payload_30)
    result_60 = await store.create_task(payload_60)

    # Deben ser dos tareas distintas (diferente id).
    assert result_30["id"] != result_60["id"]
    assert result_30["duration_min"] == 30
    assert result_60["duration_min"] == 60


async def test_create_task_dedup_same_duration_min_returns_existing(
    db_session: AsyncSession,
) -> None:
    """FIX 2 (caso positivo): mismo (title, scheduled_at, duration_min) → devuelve existente.

    La idempotencia ante reintentos con la misma tupla sigue funcionando: un retry con
    TODOS los campos iguales devuelve la tarea original (sin duplicar).
    """
    user = await _seed_user(db_session)
    store = TaskStore(db_session, user.id)

    payload = TaskCreate(
        title="Dentista",
        scheduled_at=datetime.fromisoformat("2026-06-22T10:00:00+00:00"),
        duration_min=45,
    )

    result_1 = await store.create_task(payload)
    result_2 = await store.create_task(payload)

    # Misma tupla → misma tarea (idempotencia preservada).
    assert result_1["id"] == result_2["id"]


async def test_create_task_dedup_null_duration_min_is_part_of_key(
    db_session: AsyncSession,
) -> None:
    """FIX 2 (NULL): duration_min NULL vs. un valor concreto son claves distintas.

    Una tarea sin duración y una con duración=30 y el mismo título/horario NO deben
    deduplicarse (son tareas semánticamente diferentes).
    """
    user = await _seed_user(db_session)
    store = TaskStore(db_session, user.id)

    payload_null = TaskCreate(
        title="Reunión",
        scheduled_at=datetime.fromisoformat("2026-06-22T14:00:00+00:00"),
        duration_min=None,
    )
    payload_30 = TaskCreate(
        title="Reunión",
        scheduled_at=datetime.fromisoformat("2026-06-22T14:00:00+00:00"),
        duration_min=30,
    )

    result_null = await store.create_task(payload_null)
    result_30 = await store.create_task(payload_30)

    assert result_null["id"] != result_30["id"]
    assert result_null["duration_min"] is None
    assert result_30["duration_min"] == 30


# ---------------------------------------------------------------------------
# 7. POST /tasks («Sumar un pendiente», B1) y PATCH parcial (B2)
# ---------------------------------------------------------------------------


async def test_create_task_201_returns_task_out(db_session: AsyncSession) -> None:
    """POST con lo mínimo → 201, ``pending``, ``priority`` normal, sin ``created``."""
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.post(
                "/v1/tasks", headers=_bearer(user.id), json={"title": "Comprar yerba"}
            )

        assert resp.status_code == 201
        body = resp.json()
        assert set(body.keys()) == _TASK_KEYS
        assert body["status"] == "pending"
        assert body["priority"] == "normal"
        assert body["mode"] is None
        assert body["scheduled_at"] is None
        task = await db_session.get(Task, uuid.UUID(body["id"]))
        assert task is not None
        assert task.user_id == user.id
    finally:
        app.dependency_overrides.clear()


async def test_create_task_with_mode_priority_and_schedule(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.post(
                "/v1/tasks",
                headers=_bearer(user.id),
                json={
                    "title": "Preparar la presentación",
                    "scheduled_at": "2026-12-14T15:00:00-03:00",
                    "duration_min": 60,
                    "mode": "productividad",
                    "priority": "alta",
                },
            )

        assert resp.status_code == 201
        body = resp.json()
        assert body["mode"] == "productividad"
        assert body["priority"] == "alta"
        assert body["duration_min"] == 60
        assert datetime.fromisoformat(body["scheduled_at"]) == datetime.fromisoformat(
            "2026-12-14T15:00:00-03:00"
        )
    finally:
        app.dependency_overrides.clear()


async def test_create_task_twice_inserts_two_rows(db_session: AsyncSession) -> None:
    """El alta a mano NO deduplica (a diferencia de la tool del agente)."""
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            first = await client.post(
                "/v1/tasks", headers=_bearer(user.id), json={"title": "Llamar a mamá"}
            )
            second = await client.post(
                "/v1/tasks", headers=_bearer(user.id), json={"title": "Llamar a mamá"}
            )
            listed = await client.get("/v1/tasks", headers=_bearer(user.id))

        assert first.status_code == second.status_code == 201
        assert first.json()["id"] != second.json()["id"]
        assert listed.json()["total"] == 2
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "bad_body",
    [
        {},  # title requerido.
        {"title": ""},  # title vacío.
        {"title": "x", "status": "done"},  # status lo fija el server.
        {"title": "x", "priority": "urgente"},
        {"title": "x", "mode": "trabajo"},
    ],
)
async def test_create_task_invalid_body_422(
    db_session: AsyncSession, bad_body: dict[str, object]
) -> None:
    user = await _seed_user(db_session)

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.post("/v1/tasks", headers=_bearer(user.id), json=bad_body)
        assert resp.status_code == 422
    finally:
        app.dependency_overrides.clear()


async def test_create_task_without_token_401(db_session: AsyncSession) -> None:
    client = await _client(db_session)
    try:
        async with client:
            resp = await client.post("/v1/tasks", json={"title": "x"})
        assert resp.status_code == 401
    finally:
        app.dependency_overrides.clear()


async def test_patch_task_partial_fields(db_session: AsyncSession) -> None:
    """Corregir, retintar y marcar importante sin tocar el resto."""
    user = await _seed_user(db_session)
    task = await _seed_task(
        db_session,
        user_id=user.id,
        title="Tarea",
        scheduled_at="2026-12-13T10:00:00+00:00",
        duration_min=30,
    )

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(user.id),
                json={"title": "Tarea corregida", "mode": "estudio", "priority": "alta"},
            )

        assert resp.status_code == 200
        body = resp.json()
        assert body["title"] == "Tarea corregida"
        assert body["mode"] == "estudio"
        assert body["priority"] == "alta"
        # Lo que no vino queda intacto.
        assert body["status"] == "pending"
        assert body["duration_min"] == 30
        await db_session.refresh(task)
        assert task.mode is Mode.ESTUDIO
        assert task.priority is TaskPriority.ALTA
    finally:
        app.dependency_overrides.clear()


async def test_patch_task_reschedule_and_clear(db_session: AsyncSession) -> None:
    """«Pasar a mañana» cambia ``scheduled_at``; ``null`` lo deja sin horario."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id, scheduled_at="2026-12-13T10:00:00+00:00")

    client = await _client(db_session)
    try:
        async with client:
            moved = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(user.id),
                json={"scheduled_at": "2026-12-14T10:00:00+00:00"},
            )
            cleared = await client.patch(
                f"/v1/tasks/{task.id}",
                headers=_bearer(user.id),
                json={"scheduled_at": None, "mode": None},
            )

        assert moved.status_code == 200
        assert datetime.fromisoformat(moved.json()["scheduled_at"]) == datetime.fromisoformat(
            "2026-12-14T10:00:00+00:00"
        )
        assert cleared.status_code == 200
        assert cleared.json()["scheduled_at"] is None
        assert cleared.json()["mode"] is None
    finally:
        app.dependency_overrides.clear()


async def test_completed_at_follows_the_check(db_session: AsyncSession) -> None:
    """Se fecha al completar, repetir ``done`` no la mueve y destildar la limpia."""
    user = await _seed_user(db_session)
    task = await _seed_task(db_session, user_id=user.id)
    old = await _seed_task(db_session, user_id=user.id, status=TaskStatus.DONE)

    client = await _client(db_session)
    try:
        async with client:

            async def _set(task_id: uuid.UUID, status: str) -> str | None:
                resp = await client.patch(
                    f"/v1/tasks/{task_id}", json={"status": status}, headers=_bearer(user.id)
                )
                assert resp.status_code == 200
                return resp.json()["completed_at"]

            done_at = await _set(task.id, "done")
            assert done_at is not None
            assert await _set(task.id, "done") == done_at
            assert await _set(task.id, "pending") is None
            # Una hecha de antes no tiene fecha, y repetir ``done`` no le inventa una.
            assert await _set(old.id, "done") is None
    finally:
        app.dependency_overrides.clear()


async def test_reorder_is_saved_and_new_ones_go_last(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    a, b, c = [
        await _seed_task(
            db_session, user_id=user.id, title=t, scheduled_at=f"2026-12-29T{h}:00:00+00:00"
        )
        for t, h in (("a", "08"), ("b", "09"), ("c", "10"))
    ]

    client = await _client(db_session)
    try:
        async with client:
            resp = await client.post(
                "/v1/tasks/reorder",
                json={"ids": [str(c.id), str(a.id), str(b.id)]},
                headers=_bearer(user.id),
            )
            assert resp.status_code == 204
            await _seed_task(
                db_session, user_id=user.id, title="nueva", scheduled_at="2026-12-29T07:00:00+00:00"
            )
            listed = await client.get("/v1/tasks", headers=_bearer(user.id))
        assert [(t["title"], t["position"]) for t in listed.json()["items"]] == [
            ("c", 0),
            ("a", 1),
            ("b", 2),
            ("nueva", None),
        ]
    finally:
        app.dependency_overrides.clear()


async def test_reorder_with_a_foreign_task_404_and_changes_nothing(
    db_session: AsyncSession,
) -> None:
    user_a = await _seed_user(db_session)
    user_b = await _seed_user(db_session)
    mine = await _seed_task(db_session, user_id=user_a.id, title="mía")
    foreign = await _seed_task(db_session, user_id=user_b.id, title="ajena")

    client = await _client(db_session)
    try:
        async with client:
            responses = [
                await client.post(
                    "/v1/tasks/reorder",
                    json={"ids": [str(other), str(mine.id)]},
                    headers=_bearer(user_a.id),
                )
                for other in (foreign.id, uuid.uuid4())
            ]
        assert [r.status_code for r in responses] == [404, 404]
        assert responses[0].json() == responses[1].json() == {"detail": "tarea no encontrada"}
        for task in (mine, foreign):
            await db_session.refresh(task)
            assert task.position is None
    finally:
        app.dependency_overrides.clear()
