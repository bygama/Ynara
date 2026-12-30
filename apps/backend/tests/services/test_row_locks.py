"""Dos transacciones a la vez sobre las mismas filas (``integration``, contra Postgres).

Cada una tiene su sesión y commitea: el fixture ``db_session`` es una sola transacción y no
puede esperarse a sí misma. El orden lo fuerza el bloqueo: se espera a ver frenada a la segunda
en ``pg_blocking_pids`` antes de soltar a la primera. El ``User`` se borra al final.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.token_store import EpochCopy, InMemoryTokenStore
from app.enums import EventStatus, TaskStatus
from app.models.calendar_event import CalendarEvent
from app.models.task import Task
from app.models.user import User
from app.services.auth import bump_session_epoch, heal_epoch_copy
from app.services.calendar import CalendarEventStore, OccurrenceNotFoundError
from app.services.tasks import TaskStore

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def user_id(db_engine: AsyncEngine) -> AsyncIterator[UUID]:
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        user = User()
        session.add(user)
        await session.commit()
    try:
        yield user.id
    finally:
        async with AsyncSession(db_engine) as session:
            await session.execute(delete(User).where(User.id == user.id))
            await session.commit()


async def _pid(session: AsyncSession) -> int:
    return await session.scalar(select(func.pg_backend_pid())) or 0


async def _until_blocked(engine: AsyncEngine, pid: int) -> None:
    """Vuelve cuando la conexión ``pid`` está esperando un bloqueo de otra."""
    async with asyncio.timeout(10), engine.connect() as conn:
        while not await conn.scalar(text("SELECT cardinality(pg_blocking_pids(:p))"), {"p": pid}):  # noqa: ASYNC110
            await asyncio.sleep(0.02)


class _HeldStore(InMemoryTokenStore):
    """El primer corte se queda, con la fila tomada, hasta que se lo suelte."""

    def __init__(self) -> None:
        super().__init__()
        self.holding = asyncio.Event()
        self.release = asyncio.Event()

    async def raise_user_epoch(self, sub: str, epoch: int, *, ttl_seconds: int) -> EpochCopy | None:
        before = await super().raise_user_epoch(sub, epoch, ttl_seconds=ttl_seconds)
        if not self.holding.is_set():
            self.holding.set()
            await self.release.wait()
        return before


async def _epochs(
    engine: AsyncEngine, store: InMemoryTokenStore, user_id: UUID
) -> tuple[int | None, int | None]:
    """La época de la fila y la de la copia."""
    async with AsyncSession(engine) as session:
        row = await session.scalar(select(User.session_epoch).where(User.id == user_id))
    return row, (await store.session_status(None, None, str(user_id))).user_epoch


async def test_two_cuts_at_once_count_twice(db_engine: AsyncEngine, user_id: UUID) -> None:
    store = _HeldStore()
    async with AsyncSession(db_engine) as one, AsyncSession(db_engine) as two:
        pid = await _pid(two)
        async with asyncio.timeout(20), asyncio.TaskGroup() as group:
            first = group.create_task(bump_session_epoch(one, store, user_id, ttl_seconds=600))
            await store.holding.wait()
            second = group.create_task(bump_session_epoch(two, store, user_id, ttl_seconds=600))
            await _until_blocked(db_engine, pid)
            store.release.set()

    assert (first.result(), second.result()) == (1, 2)
    assert await _epochs(db_engine, store, user_id) == (2, 2)


async def test_healing_waits_for_a_cut_in_progress(db_engine: AsyncEngine, user_id: UUID) -> None:
    """La copia ya subió y la fila todavía no: bajarla reviviría lo que se está cortando."""
    store = _HeldStore()
    async with AsyncSession(db_engine) as one, AsyncSession(db_engine) as two:
        pid = await _pid(two)
        async with asyncio.timeout(20), asyncio.TaskGroup() as group:
            group.create_task(bump_session_epoch(one, store, user_id, ttl_seconds=600))
            await store.holding.wait()
            group.create_task(heal_epoch_copy(two, store, user_id, epoch=0))
            await _until_blocked(db_engine, pid)
            store.release.set()

    assert await _epochs(db_engine, store, user_id) == (1, 1)


async def test_healing_after_a_cut_that_was_not_saved(
    db_engine: AsyncEngine, user_id: UUID
) -> None:
    store = InMemoryTokenStore()
    await store.raise_user_epoch(str(user_id), 1, ttl_seconds=600)
    async with AsyncSession(db_engine) as session:
        await heal_epoch_copy(session, store, user_id, epoch=0)
    assert await _epochs(db_engine, store, user_id) == (0, 0)


async def test_reorder_while_a_task_is_deleted(db_engine: AsyncEngine, user_id: UUID) -> None:
    """El orden espera al borrado y ve que la tarea ya no está: no cambia nada."""
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        tasks = [
            Task(user_id=user_id, title=title, status=TaskStatus.PENDING)
            for title in ("Una", "Otra")
        ]
        session.add_all(tasks)
        await session.commit()
    gone, kept = (task.id for task in tasks)

    async with AsyncSession(db_engine) as deleting, AsyncSession(db_engine) as ordering:
        pid = await _pid(ordering)
        assert await TaskStore(deleting, user_id).delete_task(gone)
        async with asyncio.timeout(20), asyncio.TaskGroup() as group:
            reorder = group.create_task(TaskStore(ordering, user_id).reorder([kept, gone]))
            await _until_blocked(db_engine, pid)
            await deleting.commit()
        await ordering.commit()

    assert reorder.result() is False
    async with AsyncSession(db_engine) as session:
        rows = (
            await session.execute(select(Task.id, Task.position).where(Task.user_id == user_id))
        ).all()
    assert [tuple(row) for row in rows] == [(kept, None)]


async def test_moving_the_same_date_at_once_leaves_one_loose_event(
    db_engine: AsyncEngine, user_id: UUID
) -> None:
    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        series = CalendarEvent(
            user_id=user_id,
            title="Clase",
            start_at=datetime(2026, 12, 16, 12, tzinfo=UTC),
            duration_min=60,
            status=EventStatus.CONFIRMED,
            notes="Llevar el TP",
            time_zone="America/Argentina/Buenos_Aires",
            recurrence=["RRULE:FREQ=WEEKLY"],
        )
        session.add(series)
        await session.commit()

    date, new_start = (datetime(2026, 12, day, 12, tzinfo=UTC) for day in (23, 24))
    async with AsyncSession(db_engine) as one, AsyncSession(db_engine) as two:
        pid = await _pid(two)
        first = await CalendarEventStore(one, user_id).move_occurrence(
            series.id, date, start_at=new_start
        )
        second = asyncio.create_task(
            CalendarEventStore(two, user_id).move_occurrence(series.id, date, start_at=new_start)
        )
        await _until_blocked(db_engine, pid)
        await one.commit()
        async with asyncio.timeout(20):
            with pytest.raises(OccurrenceNotFoundError):
                await second
        await two.rollback()

    assert first is not None
    async with AsyncSession(db_engine) as session:
        rows = await session.scalars(
            select(CalendarEvent)
            .where(CalendarEvent.user_id == user_id)
            .order_by(CalendarEvent.start_at)
        )
        saved = [(row.start_at, row.recurrence, row.notes) for row in rows]
    assert saved == [
        (series.start_at, ["RRULE:FREQ=WEEKLY", "EXDATE:20261223T120000Z"], "Llevar el TP"),
        (new_start, None, "Llevar el TP"),
    ]
