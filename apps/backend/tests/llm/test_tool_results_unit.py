"""Lo que las tools le devuelven al modelo no cambia con los campos nuevos de la pantalla (UNIT)."""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import AsyncMock, MagicMock

from app.llm.tools.calendar import (
    AgentCreateEventTool,
    AgentDeleteEventTool,
    AgentListEventsTool,
    AgentUpdateEventTool,
)
from app.llm.tools.task import (
    AgentCompleteTaskTool,
    AgentCreateTaskTool,
    AgentDeleteTaskTool,
    AgentListTasksTool,
)

_ID = str(uuid.uuid4())
_START = "2026-12-30T15:00:00+00:00"
_EVENT = {
    "id": _ID,
    "title": "Consulta",
    "start_at": _START,
    "source": "ynara",
    "notes": "algo privado",
    "meeting_url": "https://meet.example.com/abc",
}
_TASK = {"id": _ID, "title": "Pan", "status": "done", "completed_at": _START, "position": 3}


def _store(row: dict[str, object]) -> MagicMock:
    store = MagicMock()
    for name in ("create_event", "update_event", "get_event", "create_task", "get_task"):
        setattr(store, name, AsyncMock(return_value=row))
    store.set_status = AsyncMock(return_value=row)
    store.list_events = AsyncMock(return_value=([row], False))
    store.list_tasks = AsyncMock(return_value=[row])
    store.has_more_events = AsyncMock(return_value=False)
    store.delete_event = store.delete_task = AsyncMock(return_value=True)
    return store


async def test_events_go_without_notes_or_link() -> None:
    store = _store(_EVENT)
    calls: list[tuple[Any, dict[str, object]]] = [
        (AgentCreateEventTool(store), {"title": "Consulta", "start_at": _START}),
        (AgentListEventsTool(store), {"from_dt": _START, "to_dt": "2026-12-31T15:00:00+00:00"}),
        (AgentUpdateEventTool(store), {"event_id": _ID, "title": "Consulta"}),
        (AgentDeleteEventTool(store), {"event_id": _ID}),
        (AgentDeleteEventTool(store), {"event_id": _ID, "confirmed": True}),
    ]
    for tool, args in calls:
        result = str(await tool.execute(args))
        assert _ID in result
        assert "privado" not in result and "meet.example.com" not in result
        assert "notes" not in result and "meeting_url" not in result


async def test_a_series_goes_without_notes_or_link() -> None:
    series = {**_EVENT, "time_zone": "UTC", "recurrence": ["RRULE:FREQ=DAILY"]}
    store = _store(series)
    store.get_event = AsyncMock(side_effect=lambda id_: series if str(id_) == _ID else None)
    for tool, extra in (
        (AgentUpdateEventTool(store), {"title": "Consulta"}),
        (AgentDeleteEventTool(store), {"confirmed": True}),
    ):
        asked: Any = await tool.execute({"event_id": _ID, **extra})
        done = await tool.execute({"event_id": asked["target"]["id"], **extra})
        assert "changed" in done or "deleted" in done
        for result in (str(asked), str(done)):
            assert "privado" not in result and "meet.example.com" not in result
            assert "notes" not in result and "meeting_url" not in result


async def test_tasks_go_without_completed_at_or_position() -> None:
    store = _store(_TASK)
    calls: list[tuple[Any, dict[str, object]]] = [
        (AgentCreateTaskTool(store), {"title": "Pan"}),
        (AgentListTasksTool(store), {}),
        (AgentCompleteTaskTool(store), {"task_id": _ID, "status": "done"}),
        (AgentDeleteTaskTool(store), {"task_id": _ID}),
        (AgentDeleteTaskTool(store), {"task_id": _ID, "confirmed": True}),
    ]
    for tool, args in calls:
        result = str(await tool.execute(args))
        assert _ID in result
        assert "completed_at" not in result and "position" not in result
