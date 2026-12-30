"""``reminder.set`` no duplica: frena si ya hay uno pendiente parecido (``duplicates.py``).

Con Haiku, «Mandame el aviso de llamar a mamá para mañana a las 18» creaba otro en vez de
cambiarle la hora al que había. El store es un doble en memoria.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from app.core.recurrence import next_occurrence
from app.llm.tools.reminder import AgentSetReminderTool, reminder_registry
from app.schemas.reminder import ReminderCreate

_TZ = "America/Argentina/Buenos_Aires"
# Lunes 28 de diciembre de 2026, 10:00 en Buenos Aires.
_NOW = datetime(2026, 12, 28, 13, tzinfo=UTC)
_DAILY = "RRULE:FREQ=DAILY"


class _Store:
    """Lo que usan las tools de ``reminder`` de un ``ReminderStore``, en memoria."""

    def __init__(self, *reminders: dict[str, Any]) -> None:
        self.rows = [
            {"id": str(uuid.uuid4()), "status": "pending", "recurrence": None, **row}
            for row in reminders
        ]

    async def create_reminder(self, payload: ReminderCreate) -> dict[str, Any]:
        row = {"id": str(uuid.uuid4()), **payload.model_dump(mode="json"), "status": "pending"}
        self.rows.append(row)
        return {**row, "created": True}

    async def list_all(
        self, *, limit: int, offset: int, past_occurrences: bool
    ) -> list[dict[str, Any]]:
        assert past_occurrences is False
        return self.rows[offset : offset + limit]

    async def list_window(
        self, from_dt: datetime, to_dt: datetime, *, limit: int
    ) -> list[dict[str, Any]]:
        found = []
        for row in self.rows:
            at = datetime.fromisoformat(row["remind_at"])
            if row["recurrence"] and at < from_dt:
                later = next_occurrence(
                    row["recurrence"], at, tz=_TZ, after=from_dt, inclusive=True
                )
                at = later or at
            if row["status"] == "pending" and from_dt <= at < to_dt:
                found.append({**row, "remind_at": at.isoformat()})
        return found[:limit]

    async def get_reminder(self, reminder_id: uuid.UUID) -> dict[str, Any] | None:
        return next((dict(row) for row in self.rows if row["id"] == str(reminder_id)), None)

    async def update_reminder(
        self, reminder_id: uuid.UUID, updates: dict[str, Any]
    ) -> dict[str, Any]:
        row = next(row for row in self.rows if row["id"] == str(reminder_id))
        row.update({k: v.isoformat() if isinstance(v, datetime) else v for k, v in updates.items()})
        return dict(row)

    async def delete_reminder(self, reminder_id: uuid.UUID) -> bool:
        before = len(self.rows)
        self.rows = [row for row in self.rows if row["id"] != str(reminder_id)]
        return len(self.rows) < before


def _tool(store: _Store) -> AgentSetReminderTool:
    return AgentSetReminderTool(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]


async def _set(store: _Store, text: str, when: str, **extra: object) -> dict[str, Any]:
    result: dict[str, Any] = await _tool(store).execute({"text": text, "when": when, **extra})
    return result


def _mom(**fields: Any) -> dict[str, Any]:
    """Llamar a mamá, hoy a las 18."""
    return {"text": "Llamar a mamá", "remind_at": "2026-12-28T21:00:00+00:00", **fields}


async def test_a_similar_reminder_stops_it_and_says_which() -> None:
    store = _Store(_mom(), {"text": "Pagar la luz", "remind_at": "2026-12-30T12:00:00+00:00"})
    result = await _set(store, "llamar a mama", "2026-12-29T18:00:00-03:00")
    assert (result["status"], result["created"]) == ("confirmation_required", False)
    assert result["action"] == "reminder.set"
    assert [row["id"] for row in result["reminders"]] == [store.rows[0]["id"]]
    assert "reminder.update" in result["detail"]
    assert "repetí la misma llamada" in result["detail"]
    assert len(store.rows) == 2


async def test_the_same_call_again_creates_it_once_the_stop_was_seen() -> None:
    store = _Store(_mom())
    tool = _tool(store)
    args = {"text": "Llamar a mamá", "when": "2026-12-29T18:00:00-03:00"}
    for _ in range(2):
        assert (await tool.execute(args))["status"] == "confirmation_required"
    tool.turn.start_round()
    result = await tool.execute(args)
    assert result["created"] is True and "note" not in result
    again = await tool.execute(args)
    assert again["created"] is False and "acabás de crear" in again["note"]


async def test_two_vitamins_at_the_same_time_are_two_reminders() -> None:
    store = _Store({"text": "Tomar vitamina A", "remind_at": "2026-12-28T21:00:00+00:00"})
    result = await _set(store, "Tomar vitamina E", "2026-12-28T18:00:00-03:00")
    assert result["created"] is True


async def test_a_similar_one_at_the_same_time_is_not_taken_for_the_same() -> None:
    store = _Store(_mom(text="Llamar a mamá con Ana"))
    result = await _set(store, "Llamar a mamá sin Ana", "2026-12-28T18:00:00-03:00")
    assert result["status"] == "confirmation_required"


async def test_without_a_similar_one_it_is_created_at_once() -> None:
    store = _Store(_mom())
    result = await _set(store, "Llamar al contador", "2026-12-28T18:00:00-03:00")
    assert result["created"] is True


async def test_two_times_in_one_turn_are_two_reminders() -> None:
    store = _Store()
    tool = _tool(store)
    for hour in ("12", "16"):
        result = await tool.execute(
            {"text": "Tomar agua", "when": f"2026-12-28T{hour}:00:00-03:00"}
        )
        assert result["created"] is True
    assert len(store.rows) == 2


@pytest.mark.parametrize(
    "fields",
    [
        {"status": "sent"},
        {"status": "done"},
        {"status": "cancelled"},
        # Vencido y todavía sin despachar.
        {"remind_at": "2026-12-28T12:59:00+00:00"},
    ],
)
async def test_a_finished_one_does_not_count(fields: dict[str, str]) -> None:
    store = _Store(_mom(**fields))
    result = await _set(store, "Llamar a mamá", "2026-12-29T18:00:00-03:00")
    assert result["created"] is True


async def test_the_same_one_at_the_same_time_is_that_one() -> None:
    store = _Store(_mom())
    result = await _set(store, "llamar a mamá", "2026-12-28T18:00:00-03:00")
    assert (result["id"], result["created"]) == (store.rows[0]["id"], False)
    assert "No se creó nada" in result["note"]
    assert len(store.rows) == 1


async def test_a_repeating_one_already_covers_its_dates() -> None:
    pill = {"text": "Tomar la pastilla", "remind_at": "2026-12-29T00:00:00Z", "recurrence": _DAILY}
    store = _Store(pill)
    same = await _set(store, "Tomar la pastilla", "2026-12-31T21:00:00-03:00")
    assert (same["id"], same["created"]) == (store.rows[0]["id"], False)
    # La misma regla, pedida con la hora de ayer: arranca en la próxima, que es esa.
    again = await _set(store, "tomar la  PASTILLA", "2026-12-27T21:00:00-03:00", recurrence=_DAILY)
    assert (again["id"], again["created"]) == (store.rows[0]["id"], False)
    other = await _set(store, "Tomar la pastilla", "2026-12-28T13:00:00-03:00", recurrence=_DAILY)
    assert other["status"] == "confirmation_required"


async def test_the_same_time_but_repeating_stops() -> None:
    result = await _set(
        _Store(_mom()), "Llamar a mamá", "2026-12-28T18:00:00-03:00", recurrence=_DAILY
    )
    assert result["status"] == "confirmation_required"


async def test_a_date_at_the_edge_of_the_calendar_does_not_break() -> None:
    store = _Store(_mom())
    result = await _set(store, "Llamar a mamá", "9999-12-31T23:59:59+00:00")
    assert result["status"] == "confirmation_required"


# --- Elegir cuál -------------------------------------------------------------

_PILL = {"text": "Tomar la pastilla", "remind_at": "2026-12-29T00:00:00Z", "recurrence": _DAILY}
_ALLERGY = {"text": "Tomar la pastilla de la alergia", "remind_at": "2026-12-28T16:00:00Z"}


@pytest.mark.parametrize("name", ["reminder.update", "reminder.cancel"])
async def test_choosing_between_two_similar_reminders_shows_both_first(name: str) -> None:
    store = _Store(_PILL, _ALLERGY, _mom())
    registry = reminder_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    extra = {"when": "2026-12-28T22:00:00"} if name == "reminder.update" else {"confirmed": True}
    call = (name, {"reminder_id": store.rows[1]["id"], **extra})
    before = [dict(row) for row in store.rows]
    # Dos iguales de la misma tanda se frenan las dos.
    for _ in range(2):
        stopped = await registry.execute(*call)
        assert stopped["status"] == "confirmation_required"
    rows = stopped["reminders"]
    assert isinstance(rows, list)
    assert [(row["remind_at"], row["recurrence"]) for row in rows] == [
        ("2026-12-28T16:00:00Z", None),
        ("2026-12-29T00:00:00Z", _DAILY),
    ]
    detail = str(stopped["detail"])
    assert "repetí la misma llamada" in detail and "preguntale cuál" in detail
    assert store.rows == before
    registry.start_round()
    done = await registry.execute(*call)
    assert done.get("changed") is True or "deleted" in done
    # La otra pastilla queda como estaba.
    assert store.rows[0] == before[0]


async def test_an_unconfirmed_cancel_asks_for_the_confirmation_when_repeating() -> None:
    store = _Store(_PILL, _ALLERGY)
    registry = reminder_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    stopped = await registry.execute("reminder.cancel", {"reminder_id": store.rows[1]["id"]})
    assert "confirmed=true" in str(stopped["detail"])


async def test_nothing_to_choose_with_one_series_or_with_what_the_turn_created() -> None:
    series = str(uuid.uuid4())
    store = _Store(
        {**_PILL, "id": series},
        {"text": "Tomar la pastilla", "remind_at": "2026-12-30T01:00:00Z", "series_id": series},
        _mom(),
        _mom(status="done"),
    )
    registry = reminder_registry(store, tz=_TZ, now=lambda: _NOW)  # type: ignore[arg-type]
    for row, when in ((store.rows[1], "2026-12-29T23:00:00"), (store.rows[2], "2026-12-28T19:00")):
        moved = await registry.execute("reminder.update", {"reminder_id": row["id"], "when": when})
        assert moved["changed"] is True
    made = [
        await registry.execute("reminder.set", {"text": "Tomar agua", "when": f"2026-12-28T{h}:00"})
        for h in (12, 16)
    ]
    moved = await registry.execute(
        "reminder.update", {"reminder_id": made[0]["id"], "when": "2026-12-28T13:00"}
    )
    assert moved["changed"] is True
