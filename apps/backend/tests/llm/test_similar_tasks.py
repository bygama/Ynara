"""``task.create_task`` no duplica: frena si ya hay una pendiente parecida (``duplicates.py``)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from app.llm.tools.task import AgentCreateTaskTool
from app.schemas.task import TaskCreate

_TZ = "America/Argentina/Buenos_Aires"


class _Store:
    """Lo que usa ``task.create_task`` de un ``TaskStore``, en memoria."""

    def __init__(self, *tasks: dict[str, Any]) -> None:
        self.rows = [
            {
                "id": str(uuid.uuid4()),
                "status": "pending",
                "scheduled_at": None,
                "duration_min": None,
                **task,
            }
            for task in tasks
        ]

    async def create_task(self, payload: TaskCreate) -> dict[str, Any]:
        row = {"id": str(uuid.uuid4()), **payload.model_dump(mode="json"), "status": "pending"}
        self.rows.append(row)
        return {**row, "created": True}

    async def list_tasks(self, *, limit: int) -> list[dict[str, Any]]:
        return self.rows[:limit]


async def _create(store: _Store, title: str, **extra: object) -> dict[str, Any]:
    tool = AgentCreateTaskTool(store, tz=_TZ)  # type: ignore[arg-type]
    result: dict[str, Any] = await tool.execute({"title": title, **extra})
    return result


_BILL = {"title": "Pagar la luz", "scheduled_at": "2026-12-29T12:00:00Z"}
_WEDNESDAY = {"scheduled_at": "2026-12-30T09:00:00-03:00"}


async def test_a_similar_pending_task_stops_it_and_says_which() -> None:
    store = _Store(_BILL, {"title": "Comprar yerba"})
    result = await _create(store, "Pagar luz", **_WEDNESDAY)
    assert (result["status"], result["created"]) == ("confirmation_required", False)
    assert result["action"] == "task.create_task"
    assert [row["id"] for row in result["tasks"]] == [store.rows[0]["id"]]
    assert "task.delete_task" in result["detail"]
    assert "repetí la misma llamada" in result["detail"]
    # Al pasarla de día no se pierde lo que duraba.
    assert "duration_min de la anterior" in result["detail"]
    assert len(store.rows) == 2


async def test_the_same_call_again_creates_it_once_the_stop_was_seen() -> None:
    store = _Store(_BILL)
    tool = AgentCreateTaskTool(store, tz=_TZ)  # type: ignore[arg-type]
    args = {"title": "Pagar la luz", **_WEDNESDAY}
    for _ in range(2):
        assert (await tool.execute(args))["status"] == "confirmation_required"
    tool.turn.start_round()
    result = await tool.execute(args)
    assert result["created"] is True and "note" not in result
    again = await tool.execute(args)
    assert again["created"] is False and "acabás de crear" in str(again["note"])


async def test_a_done_task_does_not_count() -> None:
    store = _Store({"title": "Comprar yerba", "status": "done"})
    assert (await _create(store, "Comprar yerba"))["created"] is True


async def test_the_same_task_is_that_one() -> None:
    store = _Store(_BILL, {"title": "Comprar yerba"})
    for title, extra, row in (
        ("pagar la LUZ", {"scheduled_at": "2026-12-29T09:00:00"}, store.rows[0]),
        ("comprar yerba", {}, store.rows[1]),
    ):
        result = await _create(store, title, **extra)
        assert (result["id"], result["created"]) == (row["id"], False)
        assert "No se creó nada" in result["note"]
    assert len(store.rows) == 2


@pytest.mark.parametrize("extra", [_WEDNESDAY, {"duration_min": 30}])
async def test_with_something_else_different_it_stops(extra: dict[str, object]) -> None:
    result = await _create(_Store({"title": "Comprar yerba"}), "Comprar yerba", **extra)
    assert result["status"] == "confirmation_required"


async def test_a_similar_title_on_the_same_date_is_not_the_same_task() -> None:
    store = _Store({"title": "Comprar vitamina A"}, {"title": "Informe con Ana"})
    assert (await _create(store, "Comprar vitamina E"))["created"] is True
    stopped = await _create(store, "Informe sin Ana")
    assert stopped["status"] == "confirmation_required"


async def test_two_days_in_one_turn_are_two_tasks() -> None:
    store = _Store()
    tool = AgentCreateTaskTool(store, tz=_TZ)  # type: ignore[arg-type]
    for day in (28, 31):
        result = await tool.execute(
            {"title": "Regar las plantas", "scheduled_at": f"2026-12-{day}T18:00:00-03:00"}
        )
        assert result["created"] is True
