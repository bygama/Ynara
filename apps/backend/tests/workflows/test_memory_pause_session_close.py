"""Tests unit (sin DB) de la pausa de la memoria al cerrar la sesión (B9).

Con ``preferences.memory_paused`` prendido no se guarda nada nuevo de las charlas: el
cierre a mano (``POST /v1/sessions/{id}/close``) y el cierre por inactividad
(``close_idle_sessions``) no encolan ``consolidate_session``, y la tarea, si ya estaba en
cola cuando se prendió la pausa, no hace nada. Si la pausa no se puede leer, lo seguro
es no consolidar. La sesión es un ``MagicMock`` y ``paused_users`` va parchado.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy.exc import OperationalError

from app.api.v1.sessions import close_session
from app.core.token_store import InMemoryTokenStore
from app.enums import Mode
from app.workflows.consolidation import _async_consolidate_session
from app.workflows.session_idle_close import _async_close_idle_sessions

_NOW = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)
_DB_DOWN = OperationalError("select", {}, Exception("base caída"))


# ---------------------------------------------------------------------------
# Cierre a mano: POST /v1/sessions/{id}/close
# ---------------------------------------------------------------------------


def _open_session(user_id: uuid.UUID) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid.uuid4(),
        user_id=user_id,
        mode=Mode.PRODUCTIVIDAD,
        started_at=_NOW - timedelta(hours=1),
        ended_at=None,
        created_at=_NOW - timedelta(hours=1),
        updated_at=_NOW,
    )


async def _close(paused: bool | Exception) -> MagicMock:
    """Cierra una sesión abierta; ``paused`` dice qué devuelve la lectura de la pausa."""
    user_id = uuid.uuid4()
    cs = _open_session(user_id)
    db = MagicMock()
    db.get = AsyncMock(return_value=cs)
    db.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=lambda: cs.id))
    db.commit = AsyncMock()

    async def _refresh(obj: SimpleNamespace) -> None:
        obj.ended_at = _NOW

    db.refresh = AsyncMock(side_effect=_refresh)
    side: dict[str, object] = (
        {"side_effect": paused}
        if isinstance(paused, Exception)
        else {"return_value": {user_id} if paused else set()}
    )
    with (
        patch("app.api.v1.sessions.paused_users", AsyncMock(**side)),
        patch("app.api.v1.sessions.consolidate_session") as task,
    ):
        out = await close_session(cs.id, db, user_id, InMemoryTokenStore())
    assert out.ended_at == _NOW  # la sesión se cierra igual
    return task


async def test_manual_close_without_pause_enqueues() -> None:
    task = await _close(False)
    task.delay.assert_called_once()


async def test_manual_close_with_pause_does_not_enqueue() -> None:
    task = await _close(True)
    task.delay.assert_not_called()


async def test_manual_close_does_not_enqueue_if_the_pause_cannot_be_read() -> None:
    task = await _close(_DB_DOWN)
    task.delay.assert_not_called()


# ---------------------------------------------------------------------------
# Cierre por inactividad: close_idle_sessions
# ---------------------------------------------------------------------------


async def _close_idle(paused: str | Exception) -> tuple[MagicMock, list[str]]:
    """Cierra dos sesiones de dos usuarios; ``paused``: ``"none"``, ``"first"`` o un error."""
    users = [uuid.uuid4(), uuid.uuid4()]
    rows = [
        (uuid.uuid4(), users[0], Mode.VIDA, _NOW - timedelta(hours=1), True),
        (uuid.uuid4(), users[1], Mode.ESTUDIO, _NOW - timedelta(hours=1), True),
    ]
    db = MagicMock()
    candidates = MagicMock()
    candidates.scalars.return_value.all.return_value = [row[0] for row in rows]
    db.execute = AsyncMock(return_value=candidates)
    side: dict[str, object] = (
        {"side_effect": paused}
        if isinstance(paused, Exception)
        else {"return_value": {users[0]} if paused == "first" else set()}
    )
    with (
        patch("app.workflows.session_idle_close._close_sessions", AsyncMock(return_value=rows)),
        patch("app.workflows.session_idle_close.paused_users", AsyncMock(**side)),
        patch("app.workflows.session_idle_close.consolidate_session") as task,
    ):
        closed = await _async_close_idle_sessions(session=db, now=_NOW)
    assert closed == 2  # se cierran igual
    return task, [str(row[0]) for row in rows]


async def test_idle_close_without_pause_enqueues_every_session() -> None:
    task, ids = await _close_idle("none")
    assert sorted(c.kwargs["session_id"] for c in task.delay.call_args_list) == sorted(ids)


async def test_idle_close_skips_only_the_paused_user() -> None:
    task, ids = await _close_idle("first")
    assert [c.kwargs["session_id"] for c in task.delay.call_args_list] == [ids[1]]


async def test_idle_close_enqueues_nothing_if_the_pause_cannot_be_read() -> None:
    task, _ids = await _close_idle(_DB_DOWN)
    task.delay.assert_not_called()


# ---------------------------------------------------------------------------
# La tarea: la pausa se prendió entre el encolado y la ejecución
# ---------------------------------------------------------------------------


async def _run_task(paused: bool | Exception) -> tuple[int, AsyncMock]:
    """Corre la tarea; ``paused`` dice qué devuelve la lectura de la pausa al ejecutar."""
    user_id = uuid.uuid4()
    side: dict[str, object] = (
        {"side_effect": paused}
        if isinstance(paused, Exception)
        else {"return_value": {user_id} if paused else set()}
    )
    inner = AsyncMock(return_value=1)
    with (
        patch("app.workflows.consolidation.paused_users", AsyncMock(**side)),
        patch("app.workflows.consolidation._consolidate_session_in_db", inner),
    ):
        created = await _async_consolidate_session(
            user_id=str(user_id),
            session_id=str(uuid.uuid4()),
            mode=Mode.VIDA.value,
            llm_client=MagicMock(),
            embedder=MagicMock(),
            reranker=MagicMock(),
            retention_config=MagicMock(),
            session=MagicMock(),
        )
    return created, inner


async def test_task_does_nothing_if_the_pause_was_turned_on_after_enqueue() -> None:
    created, inner = await _run_task(True)
    assert created == 0
    inner.assert_not_awaited()


@pytest.mark.parametrize("failure", [_DB_DOWN, RuntimeError("pool agotado")])
async def test_task_does_nothing_if_the_pause_cannot_be_read(failure: Exception) -> None:
    created, inner = await _run_task(failure)
    assert created == 0
    inner.assert_not_awaited()


async def test_task_consolidates_without_pause() -> None:
    created, inner = await _run_task(False)
    assert created == 1
    inner.assert_awaited_once()
