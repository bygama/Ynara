"""Recordatorios que se repiten en ``ReminderStore`` (ADR-042 D4b, integración)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import ReminderStatus
from app.models.reminder import Reminder
from app.models.user import User
from app.schemas.reminder import ReminderCreate
from app.services.push_actions import apply_push_action
from app.services.reminders import (
    RecurrenceEndedError,
    ReminderStore,
    close_occurrence,
    move_series_to_zone,
)

pytestmark = pytest.mark.integration

_BA = ZoneInfo("America/Argentina/Buenos_Aires")
_DAILY = "RRULE:FREQ=DAILY"
# Un viernes a las 8 de la mañana, lejos en el futuro: el alta compara contra el reloj real.
_NOW = datetime(2030, 3, 1, 8, 0, tzinfo=_BA)
_NINE = _NOW.replace(hour=9)
_DAY = timedelta(days=1)


async def _store(session: AsyncSession) -> ReminderStore:
    user = User(email=f"rec-{uuid4().hex}@example.com", time_zone="America/Argentina/Buenos_Aires")
    session.add(user)
    await session.flush()
    return ReminderStore(session, user.id)


async def _series(
    store: ReminderStore, *, rule: str = _DAILY, at: datetime = _NINE
) -> dict[str, object]:
    return await store.add_reminder(ReminderCreate(text="Pastilla", remind_at=at, recurrence=rule))


def _id(result: dict[str, object] | None) -> UUID:
    assert result is not None
    return UUID(str(result["id"]))


def _when(result: dict[str, object] | None) -> datetime:
    assert result is not None
    return datetime.fromisoformat(str(result["remind_at"]))


async def _done(store: ReminderStore, reminder_id: UUID, now: datetime = _NOW) -> dict[str, object]:
    updated = await store.update_reminder(reminder_id, {"status": ReminderStatus.DONE}, now=now)
    assert updated is not None
    return updated


async def test_create_starts_on_the_first_date_of_the_rule(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    created = await _series(store, rule="RRULE:FREQ=WEEKLY;BYDAY=MO")
    assert created["recurrence"] == "RRULE:FREQ=WEEKLY;BYDAY=MO"
    assert _when(created) == _NINE + 3 * _DAY


async def test_create_with_a_time_already_past_starts_next_time(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    an_hour_ago = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    assert _when(await _series(store, at=an_hour_ago)) == an_hour_ago + _DAY


async def test_create_after_until_is_rejected(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    with pytest.raises(RecurrenceEndedError):
        await _series(store, rule="RRULE:FREQ=DAILY;UNTIL=20300228")


async def test_the_dedupe_tells_a_repeating_one_apart(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    once = ReminderCreate(text="Pastilla", remind_at=_NINE)
    daily = ReminderCreate(text="Pastilla", remind_at=_NINE, recurrence=_DAILY)
    results = [await store.create_reminder(p) for p in (once, daily, daily)]
    assert [r["created"] for r in results] == [True, True, False]


async def test_done_closes_one_day_and_undo_reopens_only_that_day(
    db_session: AsyncSession,
) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))

    closed = await _done(store, series_id)

    assert _id(closed) != series_id
    assert (closed["status"], closed["series_id"]) == ("done", str(series_id))
    assert _when(closed) == _NINE
    series = await store.get_reminder(series_id)
    assert series is not None
    assert (series["status"], series["recurrence"]) == ("pending", _DAILY)
    assert _when(series) == _NINE + _DAY

    undone = await store.update_reminder(_id(closed), {"status": ReminderStatus.PENDING}, now=_NOW)
    assert undone is not None
    assert (undone["status"], _when(undone)) == ("pending", _NINE)
    assert _when(await store.get_reminder(series_id)) == _NINE + _DAY


async def test_a_double_done_does_not_close_tomorrow(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    first = await _done(store, series_id)
    second = await _done(store, series_id)
    assert second["id"] == first["id"]
    assert _when(await store.get_reminder(series_id)) == _NINE + _DAY


async def test_done_on_the_last_date_ends_the_series(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store, rule="RRULE:FREQ=DAILY;UNTIL=20300301"))
    closed = await _done(store, series_id)
    assert _id(closed) == series_id
    assert (closed["status"], closed["recurrence"]) == ("done", None)


async def test_moving_the_series_back_to_a_closed_date_reuses_its_row(
    db_session: AsyncSession,
) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    first = await _done(store, series_id)
    await store.update_reminder(series_id, {"remind_at": _NINE}, now=_NOW)
    assert (await _done(store, series_id))["id"] == first["id"]


async def test_changing_the_hour_or_the_rule(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    # Las 7 ya pasaron hoy: arranca mañana.
    moved = await store.update_reminder(series_id, {"remind_at": _NOW.replace(hour=7)}, now=_NOW)
    assert _when(moved) == _NOW.replace(hour=7) + _DAY
    weekly = await store.update_reminder(
        series_id, {"recurrence": "RRULE:FREQ=WEEKLY;BYDAY=MO"}, now=_NOW
    )
    assert _when(weekly) == _NOW.replace(hour=7) + 3 * _DAY
    stopped = await store.update_reminder(series_id, {"recurrence": None}, now=_NOW)
    assert stopped is not None
    assert (stopped["recurrence"], _when(stopped)) == (None, _NOW.replace(hour=7) + 3 * _DAY)
    with pytest.raises(RecurrenceEndedError):
        await store.update_reminder(
            series_id, {"recurrence": "RRULE:FREQ=DAILY;UNTIL=20300101"}, now=_NOW
        )


async def test_the_window_shows_the_series_on_a_later_day(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    await _series(store)
    monday = _NOW.replace(hour=0) + 3 * _DAY
    await store.add_reminder(ReminderCreate(text="Temprano", remind_at=monday))

    found = await store.list_window(monday, monday + _DAY)

    assert [(r["text"], _when(r)) for r in found] == [
        ("Temprano", monday),
        ("Pastilla", _NINE + 3 * _DAY),
    ]
    assert len(await store.list_window(monday, monday + _DAY, limit=1)) == 1
    # Una ventana que la regla no toca.
    assert await store.list_window(monday + _DAY, monday + _DAY + timedelta(hours=8)) == []


async def test_old_days_are_purged_and_hidden_from_the_tool(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    for day in range(12):
        await _done(store, series_id, now=_NOW + day * _DAY)
    kept = await db_session.scalar(
        select(func.count()).select_from(Reminder).where(Reminder.series_id == series_id)
    )
    assert kept == 8
    assert len(await store.list_all(past_occurrences=False)) == 1


async def test_pending_ones_come_first_for_the_tool(db_session: AsyncSession) -> None:
    # La tool corta la lista: por fecha sola, los que ya sonaron taparían lo que viene (#670).
    store = await _store(db_session)
    for text, days, status in (
        ("Viejo", -3, ReminderStatus.SENT),
        ("Ayer", -1, ReminderStatus.SENT),
        ("Pasado", 2, ReminderStatus.PENDING),
        ("Mañana", 1, ReminderStatus.PENDING),
    ):
        row = await store.add_reminder(ReminderCreate(text=text, remind_at=_NINE + days * _DAY))
        await store.update_reminder(_id(row), {"status": status})

    assert [r["text"] for r in await store.list_all(limit=3, past_occurrences=False)] == [
        "Mañana",
        "Pasado",
        "Ayer",
    ]
    assert [r["text"] for r in await store.list_all(limit=2)] == ["Viejo", "Ayer"]


async def test_deleting_the_series_deletes_its_days(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    await _done(store, series_id)
    assert await store.delete_reminder(series_id)
    assert await store.list_all() == []


async def test_snooze_moves_only_that_day(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    closed_id = _id(await _done(store, series_id))
    assert await apply_push_action(
        db_session, user_id=store._user_id, reminder_id=closed_id, action="snooze", now=_NINE
    )
    snoozed = await store.get_reminder(closed_id)
    assert snoozed is not None
    assert (snoozed["status"], _when(snoozed)) == ("pending", _NINE + timedelta(minutes=10))
    assert _when(await store.get_reminder(series_id)) == _NINE + _DAY


async def test_postpone_moves_one_day_and_undo_puts_it_back(db_session: AsyncSession) -> None:
    """Antes de que suene: el día sale de la serie, que sigue a las 9. Deshacer no lo pierde."""
    store = await _store(db_session)
    series_id = _id(await _series(store))
    later = await store.postpone(
        series_id, _NINE + timedelta(hours=1), occurrence_at=_NINE, now=_NOW
    )
    assert later is not None
    assert (later["status"], later["series_id"]) == ("pending", str(series_id))
    assert _when(later) == _NINE + timedelta(hours=1)
    assert _when(await store.get_reminder(series_id)) == _NINE + _DAY
    back = await store.postpone(_id(later), _NINE, occurrence_at=_when(later), now=_NOW)
    assert back is not None
    assert (back["id"], back["status"], _when(back)) == (later["id"], "pending", _NINE)


@pytest.mark.parametrize("to", [_NINE + timedelta(hours=1), _NINE + _DAY])
async def test_an_old_screen_acts_on_the_day_it_shows(
    db_session: AsyncSession, to: datetime
) -> None:
    """Pospuesto en otro lado (aun a otro día), el id de la serie sigue siendo el de ese día."""
    store = await _store(db_session)
    series_id = _id(await _series(store, rule="RRULE:FREQ=WEEKLY"))
    moved_id = _id(await store.postpone(series_id, to, occurrence_at=_NINE, now=_NOW))
    again = await store.postpone(
        series_id, to + timedelta(minutes=10), occurrence_at=_NINE, now=_NOW
    )
    assert (_id(again), _when(again)) == (moved_id, to + timedelta(minutes=10))
    closed = await store.update_reminder(
        series_id, {"status": ReminderStatus.DONE}, occurrence_at=_NINE, now=_NOW
    )
    assert closed is not None
    assert (_id(closed), closed["status"]) == (moved_id, "done")
    # Ya está hecho: posponerlo lo haría sonar de nuevo.
    assert await store.postpone(series_id, to, occurrence_at=_NINE, now=_NOW) is None
    assert [_when(r) for r in await store.list_all()][-1] == _NINE + 7 * _DAY


async def test_after_midnight_the_day_shown_is_yesterday(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    late = _NOW.replace(hour=23, minute=55)
    series_id = _id(await _series(store, at=late))
    series = await db_session.get(Reminder, series_id)
    assert series is not None
    sent = await close_occurrence(
        db_session, series, status=ReminderStatus.SENT, next_at=late + _DAY
    )
    now = late + timedelta(minutes=6)
    to = now + timedelta(minutes=10)
    moved = await store.postpone(series_id, to, occurrence_at=late, now=now)
    assert (_id(moved), _when(moved)) == (sent.id, to)
    assert _when(await store.get_reminder(series_id)) == late + _DAY


async def test_a_stopped_series_still_finds_its_days(db_session: AsyncSession) -> None:
    """Dejó de repetirse y quedó la de mañana: una pantalla vieja sigue tocando la de hoy."""
    store = await _store(db_session)
    series_id = _id(await _series(store))
    series = await db_session.get(Reminder, series_id)
    assert series is not None
    today = await close_occurrence(
        db_session, series, status=ReminderStatus.SENT, next_at=_NINE + _DAY
    )
    await store.update_reminder(series_id, {"recurrence": None}, now=_NINE)
    to = _NINE + timedelta(minutes=10)
    moved = await store.postpone(series_id, to, occurrence_at=_NINE, now=_NINE)
    done = {"status": ReminderStatus.DONE}
    closed = await store.update_reminder(series_id, done, occurrence_at=_NINE, now=_NINE)
    assert (_id(moved), _id(closed)) == (today.id, today.id)
    last = await store.get_reminder(series_id)
    assert last is not None
    assert (last["status"], _when(last)) == ("pending", _NINE + _DAY)


async def test_a_day_the_series_does_not_have_changes_nothing(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    gone = _NINE - 3 * _DAY
    assert await store.postpone(series_id, _NINE + _DAY, occurrence_at=gone, now=_NOW) is None
    done = {"status": ReminderStatus.DONE}
    assert await store.update_reminder(series_id, done, occurrence_at=gone, now=_NOW) is None
    assert [_when(r) for r in await store.list_all()] == [_NINE]


async def test_postpone_the_last_date_ends_the_series(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store, rule="RRULE:FREQ=DAILY;UNTIL=20300301"))
    moved = await store.postpone(series_id, _NINE + _DAY, occurrence_at=_NINE, now=_NOW)
    assert moved is not None
    assert (_id(moved), moved["recurrence"]) == (series_id, None)
    assert (moved["status"], _when(moved)) == ("pending", _NINE + _DAY)


async def test_postpone_to_a_past_hour_does_not_notify_again(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    once = _id(await store.add_reminder(ReminderCreate(text="Pastilla", remind_at=_NINE)))
    now = _NINE + timedelta(minutes=2)
    moved = await store.postpone(once, now + timedelta(minutes=10), occurrence_at=_NINE, now=now)
    assert moved is not None and moved["status"] == "pending"
    back = await store.postpone(once, _NINE, occurrence_at=_NINE, now=now)
    assert back is not None
    assert (back["status"], _when(back)) == ("sent", _NINE)


async def test_postpone_a_cancelled_or_foreign_one_finds_nothing(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    other = await _store(db_session)
    assert await other.postpone(series_id, _NINE, occurrence_at=_NINE, now=_NOW) is None
    await store.update_reminder(series_id, {"status": ReminderStatus.CANCELLED}, now=_NOW)
    assert await store.postpone(series_id, _NINE, occurrence_at=_NINE, now=_NOW) is None


async def test_undo_with_the_series_id_reopens_today(db_session: AsyncSession) -> None:
    """Una pantalla sin actualizar deshace con el id que tocó, el de la serie."""
    store = await _store(db_session)
    series_id = _id(await _series(store))
    closed = await _done(store, series_id)
    undone = await store.update_reminder(series_id, {"status": ReminderStatus.PENDING}, now=_NOW)
    assert undone is not None
    assert (undone["id"], undone["status"]) == (closed["id"], "pending")
    assert _when(await store.get_reminder(series_id)) == _NINE + _DAY


async def test_done_with_a_new_text_keeps_the_text(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    closed = await store.update_reminder(
        series_id, {"status": ReminderStatus.DONE, "text": "Vitamina"}, now=_NOW
    )
    assert closed is not None
    assert (closed["text"], closed["status"]) == ("Vitamina", "done")


async def test_a_new_time_zone_keeps_the_hour(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    user = await db_session.get(User, store._user_id)
    assert user is not None
    madrid = ZoneInfo("Europe/Madrid")

    async def move(new: str, now: datetime) -> datetime:
        await move_series_to_zone(db_session, user.id, old=user.time_zone, new=new, now=now)
        user.time_zone = new
        return _when(await store.get_reminder(series_id))

    # En Madrid las 9 de hoy ya pasaron: la de hoy queda a las 9 de Buenos Aires.
    assert await move("Europe/Madrid", _NOW) == _NINE
    closed = await _done(store, series_id, now=_NINE)
    assert _when(closed) == _NINE
    tomorrow = datetime(2030, 3, 2, 9, tzinfo=madrid)
    assert _when(await store.get_reminder(series_id)) == tomorrow
    # De vuelta: mañana a las 9, no dos veces hoy.
    assert await move("America/Argentina/Buenos_Aires", _NINE) == _NINE + _DAY


async def test_far_dates_are_a_clean_error(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    far = datetime(9999, 12, 31, 23, tzinfo=UTC)
    with pytest.raises(RecurrenceEndedError):
        await _series(store, at=far, rule="RRULE:FREQ=DAILY;UNTIL=20300101")
    # Una fecha muy vieja arranca en la próxima, sin recorrer los siglos del medio.
    old = await _series(store, at=datetime(2, 12, 20, 12, tzinfo=UTC))
    assert _when(old) > datetime.now(UTC)


async def test_going_and_coming_back_does_not_lose_the_day(db_session: AsyncSession) -> None:
    """Lunes 22:30 en Buenos Aires, «los lunes a las 23»: Madrid ya está en el martes."""
    store = await _store(db_session)
    monday = datetime(2030, 3, 4, 22, 30, tzinfo=_BA)
    at = monday.replace(hour=23, minute=0)
    series_id = _id(await _series(store, at=at, rule="RRULE:FREQ=WEEKLY;BYDAY=MO"))
    ba, madrid = "America/Argentina/Buenos_Aires", "Europe/Madrid"
    for old, new in ((ba, madrid), (madrid, ba)):
        await move_series_to_zone(db_session, store._user_id, old=old, new=new, now=monday)
        assert _when(await store.get_reminder(series_id)) == at


async def test_a_cancelled_series_stays_out_of_the_day_shortcuts(db_session: AsyncSession) -> None:
    store = await _store(db_session)
    series_id = _id(await _series(store))
    await _done(store, series_id)
    await store.update_reminder(series_id, {"status": ReminderStatus.CANCELLED}, now=_NOW)
    back = await store.update_reminder(series_id, {"status": ReminderStatus.PENDING}, now=_NOW)
    assert back is not None
    assert (_id(back), back["status"]) == (series_id, "pending")
