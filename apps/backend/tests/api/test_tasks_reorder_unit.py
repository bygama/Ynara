"""``POST /v1/tasks/reorder`` sin DB (UNIT): el reparto de lugares, el 404 y el límite."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.dialects import postgresql

from app.core.config import get_settings
from app.core.deps import get_db, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.enums import TaskStatus
from app.main import app
from app.models.task import Task


def _tasks(names: str, done: str = "") -> dict[str, Task]:
    """Una tarea por letra, en orden de ``id``, como las trae la consulta."""
    return {
        name: Task(
            id=uuid.UUID(int=i),
            title=name,
            status=TaskStatus.DONE if name in done else TaskStatus.PENDING,
        )
        for i, name in enumerate(names, start=1)
    }


def _db(tasks: dict[str, Task]) -> MagicMock:
    result = MagicMock()
    result.scalars.return_value.all.return_value = list(tasks.values())
    db = MagicMock()
    db.execute = AsyncMock(return_value=result)
    db.flush, db.commit = AsyncMock(), AsyncMock()
    return db


async def _reorder(
    db: MagicMock, ids: list[object], store: InMemoryTokenStore | None = None
) -> httpx.Response:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: store or InMemoryTokenStore()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.post(
                "/v1/tasks/reorder",
                json={"ids": [str(i) for i in ids]},
                headers={"Authorization": f"Bearer {create_access_token(str(_USER))}"},
            )
    finally:
        app.dependency_overrides.clear()


_USER = uuid.uuid4()


@pytest.mark.parametrize(
    ("asked", "done", "expected"),
    [
        ("dacb", "", "dacb"),
        # Una parte: ``d`` y ``b`` se reparten sus lugares, ``a`` y ``c`` no se mueven.
        ("db", "", "adcb"),
        # ``c`` se completó en otro dispositivo: se ignora.
        ("dcab", "c", "dab"),
    ],
)
async def test_saves_the_order(asked: str, done: str, expected: str) -> None:
    tasks = _tasks("abcd", done)
    db = _db(tasks)
    res = await _reorder(db, [tasks[name].id for name in asked])
    assert (res.status_code, res.content) == (204, b"")
    db.commit.assert_awaited_once()
    placed = {t.position: name for name, t in tasks.items() if t.position is not None}
    assert "".join(placed[i] for i in range(len(placed))) == expected


async def test_the_starting_order_is_the_one_on_screen() -> None:
    """La consulta viene por ``id``: lo que no se mueve conserva su lugar de ``list_tasks``."""
    tasks = _tasks("abcde")
    tasks["d"].position, tasks["c"].position = 0, 1
    tasks["e"].scheduled_at = datetime(2026, 12, 30, tzinfo=UTC)
    # En pantalla: d c (con lugar), e (con horario), a b (por id).
    assert (await _reorder(_db(tasks), [tasks["b"].id, tasks["d"].id])).status_code == 204
    assert "".join(sorted(tasks, key=lambda n: tasks[n].position or 0)) == "bcead"


async def test_locks_the_account_and_reads_only_their_tasks() -> None:
    tasks = _tasks("ab")
    db = _db(tasks)
    await _reorder(db, [tasks["b"].id, tasks["a"].id])
    lock, read = (
        call.args[0].compile(dialect=postgresql.dialect()) for call in db.execute.await_args_list
    )
    assert str(lock).endswith("FOR NO KEY UPDATE")
    assert _USER in lock.params.values()
    assert "tasks.user_id = " in str(read)
    assert _USER in read.params.values()
    # Las filas quedan tomadas, siempre en el mismo orden: un borrado simultáneo espera.
    assert str(read).endswith("ORDER BY tasks.id FOR NO KEY UPDATE")


async def test_one_that_is_not_theirs_404_and_nothing_changes() -> None:
    tasks = _tasks("ab")
    db = _db(tasks)
    res = await _reorder(db, [tasks["b"].id, uuid.uuid4(), tasks["a"].id])
    assert (res.status_code, res.json()) == (404, {"detail": "tarea no encontrada"})
    assert [t.position for t in tasks.values()] == [None, None]
    db.commit.assert_not_awaited()


async def test_a_bad_body_422_and_the_limit_429_before_the_db() -> None:
    one = uuid.uuid4()
    db, store = _db({}), InMemoryTokenStore()
    assert (await _reorder(db, [])).status_code == 422
    assert (await _reorder(db, [one, one])).status_code == 422
    db.execute.assert_not_awaited()
    for _ in range(get_settings().tasks_max_requests):
        assert (await _reorder(_db({}), [one], store)).status_code == 404
    assert (await _reorder(db, [one], store)).status_code == 429
    db.execute.assert_not_awaited()
