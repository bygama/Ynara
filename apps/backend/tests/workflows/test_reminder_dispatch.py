"""Tests del despacho de recordatorios vencidos (``dispatch_due_reminders``, ADR-042).

- **Unit (sin DB)**: el task wrapper corre el cuerpo async y no tumba el worker.
- **Integración** (``integration``): con ``now`` y un notifier fake, despacha solo los
  vencidos, manda el aviso con el texto del recordatorio a las suscripciones web del
  dueño, respeta ``notify_reminders`` y el tope de antigüedad, reintenta un fallo
  pasajero, aísla un fallo por recordatorio y borra las suscripciones muertas.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import get_settings
from app.core.push_action_token import verify_push_action_token
from app.enums import DevicePlatform, ReminderStatus
from app.models.device_token import DeviceToken
from app.models.reminder import Reminder
from app.models.user import User
from app.services.notifications import DeliveryReport
from app.services.reminders import ReminderStore
from app.workflows import reminder_dispatch
from app.workflows.reminder_dispatch import (
    MAX_AGE,
    _async_dispatch_due_reminders,
    dispatch_due_reminders,
)
from tests.workflows.push_fakes import FakeNotifier, seed_user, seed_web_subscription

# ---------------------------------------------------------------------------
# Unit: el task wrapper es fail-open
# ---------------------------------------------------------------------------


class TestDispatchTaskWrapper:
    def test_success_runs_async_and_returns_none(self) -> None:
        with patch(
            "app.workflows.reminder_dispatch._async_dispatch_due_reminders", new_callable=AsyncMock
        ) as mock_async:
            mock_async.return_value = 3
            assert dispatch_due_reminders() is None
            mock_async.assert_awaited_once()

    def test_does_not_propagate_if_async_raises(self) -> None:
        with (
            patch(
                "app.workflows.reminder_dispatch._async_dispatch_due_reminders",
                new_callable=AsyncMock,
            ) as mock_async,
            patch("app.workflows.reminder_dispatch.logger.error") as mock_log,
        ):
            mock_async.side_effect = RuntimeError("DB caida")
            assert dispatch_due_reminders() is None
            mock_log.assert_called_once()


def test_reminder_message_follows_the_contract() -> None:
    reminder_id = uuid.uuid4()
    at = datetime(2026, 12, 16, 19, 34, tzinfo=UTC)
    message = reminder_dispatch.reminder_message(
        reminder_id, "Llamar a mamá", at, action_token="tok"
    )
    assert (message.title, message.body, message.url, message.tag) == (
        "Llamar a mamá",
        "Recordatorio · 19:34",
        "/hoy",
        f"reminder:{reminder_id}",
    )
    payload = json.loads(message.payload())
    assert payload["actions"] == [
        {"action": "done", "title": "Hecho"},
        {"action": "snooze", "title": "En 10 minutos"},
    ]
    assert payload["action_token"] == "tok"
    # El token es una credencial: no aparece en el repr del mensaje.
    assert "tok" not in repr(message)


def test_a_long_reminder_text_is_clipped_in_the_title() -> None:
    at = datetime(2026, 12, 16, 9, 5, tzinfo=UTC)
    message = reminder_dispatch.reminder_message(uuid.uuid4(), "x" * 200, at, action_token="t")
    assert len(message.title) == 80
    assert message.title.endswith("…")
    assert message.body == "Recordatorio · 09:05"


# ---------------------------------------------------------------------------
# Integración
# ---------------------------------------------------------------------------


async def _seed_reminder(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    text: str,
    remind_at: datetime,
    status: ReminderStatus = ReminderStatus.PENDING,
) -> Reminder:
    reminder = Reminder(user_id=user_id, text=text, remind_at=remind_at, status=status)
    session.add(reminder)
    await session.flush()
    await session.refresh(reminder)
    return reminder


@pytest.mark.integration
async def test_dispatch_only_due_marks_sent_and_pushes_the_text(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    endpoint = await seed_web_subscription(db_session, user.id)

    due = await _seed_reminder(
        db_session, user_id=user.id, text="Vencido", remind_at=now - timedelta(minutes=5)
    )
    at_now = await _seed_reminder(db_session, user_id=user.id, text="Justo ahora", remind_at=now)
    future = await _seed_reminder(
        db_session, user_id=user.id, text="Futuro", remind_at=now + timedelta(seconds=1)
    )
    done = await _seed_reminder(
        db_session,
        user_id=user.id,
        text="Ya lo hice",
        remind_at=now - timedelta(minutes=5),
        status=ReminderStatus.DONE,
    )
    cancelled = await _seed_reminder(
        db_session,
        user_id=user.id,
        text="Cancelado",
        remind_at=now - timedelta(minutes=5),
        status=ReminderStatus.CANCELLED,
    )

    notifier = FakeNotifier()
    dispatched = await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    assert dispatched == 2
    for row in (due, at_now, future, done, cancelled):
        await db_session.refresh(row)
    assert due.status is ReminderStatus.SENT
    assert at_now.status is ReminderStatus.SENT
    assert future.status is ReminderStatus.PENDING
    assert done.status is ReminderStatus.DONE
    assert cancelled.status is ReminderStatus.CANCELLED

    assert [m.title for m in notifier.messages] == ["Vencido", "Justo ahora"]
    assert notifier.messages[0].tag == f"reminder:{due.id}"
    for targets, _message in notifier.calls:
        assert [t.endpoint for t in targets] == [endpoint]


@pytest.mark.integration
async def test_the_reminder_alert_has_local_time_and_a_token_for_that_reminder(
    db_session: AsyncSession,
) -> None:
    # Hora real: el token vence a las 24 h de ``now`` y se valida contra el reloj.
    now = datetime.now(UTC)
    remind_at = now - timedelta(seconds=30)
    user = await seed_user(db_session, time_zone="America/Argentina/Buenos_Aires")
    await seed_web_subscription(db_session, user.id)
    reminder = await _seed_reminder(
        db_session, user_id=user.id, text="Sacar la ropa", remind_at=remind_at
    )

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    (message,) = notifier.messages
    local = remind_at.astimezone(ZoneInfo("America/Argentina/Buenos_Aires"))
    assert message.body == f"Recordatorio · {local:%H:%M}"
    assert [a.action for a in message.actions] == ["done", "snooze"]
    assert message.action_token is not None
    claims = verify_push_action_token(message.action_token, settings=get_settings())
    assert (claims.user_id, claims.reminder_id) == (user.id, reminder.id)


@pytest.mark.integration
async def test_only_the_owners_web_subscriptions_with_keys(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    owner = await seed_user(db_session)
    other = await seed_user(db_session)
    mine = await seed_web_subscription(db_session, owner.id)
    await seed_web_subscription(db_session, other.id)
    db_session.add(DeviceToken(user_id=owner.id, platform=DevicePlatform.IOS, token="ios-tok"))
    await db_session.flush()
    await _seed_reminder(
        db_session, user_id=owner.id, text="Del owner", remind_at=now - timedelta(minutes=1)
    )

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    [(targets, _message)] = notifier.calls
    assert [t.endpoint for t in targets] == [mine]


@pytest.mark.integration
async def test_notify_reminders_off_marks_sent_without_pushing(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session, preferences={"notify_reminders": False})
    await seed_web_subscription(db_session, user.id)
    reminder = await _seed_reminder(
        db_session, user_id=user.id, text="Callado", remind_at=now - timedelta(minutes=1)
    )

    notifier = FakeNotifier()
    assert await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier) == 1
    assert notifier.calls == []
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


@pytest.mark.integration
async def test_too_old_is_marked_sent_without_pushing(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    stale = await _seed_reminder(
        db_session,
        user_id=user.id,
        text="Viejo",
        remind_at=now - MAX_AGE - timedelta(seconds=1),
    )

    notifier = FakeNotifier()
    assert await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier) == 1
    assert notifier.calls == []
    await db_session.refresh(stale)
    assert stale.status is ReminderStatus.SENT


@pytest.mark.integration
async def test_without_subscriptions_it_is_still_marked_sent(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    reminder = await _seed_reminder(
        db_session, user_id=user.id, text="Sin dispositivos", remind_at=now
    )
    notifier = FakeNotifier()
    assert await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier) == 1
    assert notifier.calls == []
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


@pytest.mark.integration
async def test_only_transient_failures_stay_pending_for_the_next_run(
    db_session: AsyncSession,
) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    reminder = await _seed_reminder(db_session, user_id=user.id, text="Reintento", remind_at=now)

    flaky = FakeNotifier(lambda targets: DeliveryReport(retry=len(targets)))
    assert await _async_dispatch_due_reminders(session=db_session, now=now, notifier=flaky) == 0
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.PENDING
    assert len(flaky.calls) == 1  # una sola vez por corrida

    later = now + timedelta(minutes=1)
    assert (
        await _async_dispatch_due_reminders(session=db_session, now=later, notifier=FakeNotifier())
        == 1
    )
    await db_session.refresh(reminder)
    assert reminder.status is ReminderStatus.SENT


@pytest.mark.integration
async def test_gone_subscriptions_are_deleted(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    dead = await seed_web_subscription(db_session, user.id)
    alive = await seed_web_subscription(db_session, user.id)
    await _seed_reminder(db_session, user_id=user.id, text="Hola", remind_at=now)

    notifier = FakeNotifier(lambda _targets: DeliveryReport(sent=1, gone=[dead]))
    assert await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier) == 1

    tokens = set(
        (await db_session.execute(select(DeviceToken.token).where(DeviceToken.user_id == user.id)))
        .scalars()
        .all()
    )
    assert tokens == {alive}


@pytest.mark.integration
async def test_one_failing_reminder_does_not_stop_the_rest(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Se espía ``logger.error`` en vez de usar ``caplog``: otro test del suite puede dejar
    tocado el estado global de logging y la captura por handler queda vacía (ver
    ``tests/services/test_devices.py``)."""
    now = datetime.now(UTC)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    first = await _seed_reminder(
        db_session, user_id=user.id, text="Texto privado", remind_at=now - timedelta(minutes=2)
    )
    second = await _seed_reminder(
        db_session, user_id=user.id, text="El otro", remind_at=now - timedelta(minutes=1)
    )

    calls = 0

    def _boom_once(targets: object) -> DeliveryReport:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("Texto privado")
        return DeliveryReport(sent=1)

    notifier = FakeNotifier(_boom_once)  # type: ignore[arg-type]
    error_spy = MagicMock()
    monkeypatch.setattr(reminder_dispatch.logger, "error", error_spy)
    dispatched = await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    assert dispatched == 1
    await db_session.refresh(first)
    await db_session.refresh(second)
    assert first.status is ReminderStatus.PENDING  # el siguiente minuto lo vuelve a intentar
    assert second.status is ReminderStatus.SENT
    assert error_spy.call_count == 1
    fmt, *args = error_spy.call_args.args
    rendered = fmt % tuple(args)
    assert str(first.id) in rendered
    assert "RuntimeError" in rendered
    assert "Texto privado" not in rendered


@pytest.mark.integration
@pytest.mark.parametrize("repeats", [False, True])
async def test_two_overlapping_runs_push_each_reminder_once(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch, repeats: bool
) -> None:
    """Dos corridas a la vez (beat atrasado + la siguiente), con commit real por fila.

    Cada corrida lista los mismos vencidos, pero ``FOR UPDATE SKIP LOCKED`` deja que solo
    una tome cada fila: el aviso sale una vez por recordatorio. Las filas se commitean de
    verdad (como en el worker), así que el test las borra al final.
    """
    now = datetime.now(UTC)
    async with AsyncSession(db_engine, expire_on_commit=False) as seed:
        user = await seed_user(seed)
        await seed_web_subscription(seed, user.id)
        reminder_ids = [
            (
                await _seed_reminder(
                    seed, user_id=user.id, text=f"r{i}", remind_at=now - timedelta(seconds=i + 1)
                )
            ).id
            for i in range(6)
        ]
        if repeats:
            await seed.execute(
                update(Reminder)
                .where(Reminder.id.in_(reminder_ids))
                .values(recurrence="RRULE:FREQ=DAILY")
            )
        await seed.commit()
    user_id = user.id

    @asynccontextmanager
    async def _engine_session(_settings: object) -> AsyncIterator[AsyncSession]:
        async with AsyncSession(db_engine, expire_on_commit=False) as session:
            yield session
            await session.commit()

    monkeypatch.setattr(reminder_dispatch, "worker_session", _engine_session)

    class _SlowNotifier(FakeNotifier):
        async def send(self, *, targets, message):  # type: ignore[no-untyped-def]
            await asyncio.sleep(0.05)  # la otra corrida avanza mientras esta manda
            return await super().send(targets=targets, message=message)

    notifier = _SlowNotifier()
    try:
        first, second = await asyncio.gather(
            _async_dispatch_due_reminders(now=now, notifier=notifier),
            _async_dispatch_due_reminders(now=now, notifier=notifier),
        )

        tags = [message.tag for message in notifier.messages]
        assert first + second >= len(reminder_ids)
        if repeats:
            # Una vez cada una, y todas quedan en mañana: ninguna se salteó un día.
            async with AsyncSession(db_engine) as check:
                days = (
                    await check.scalars(
                        select(Reminder.id).where(Reminder.series_id.in_(reminder_ids))
                    )
                ).all()
                dates = (
                    await check.scalars(
                        select(Reminder.remind_at).where(Reminder.id.in_(reminder_ids))
                    )
                ).all()
            mine = {f"reminder:{day}" for day in days}
            assert len(mine) == len(reminder_ids)
            assert sorted(tag for tag in tags if tag in mine) == sorted(mine)
            assert all(now < at <= now + timedelta(days=1) for at in dates)
            return
        mine = {f"reminder:{reminder_id}" for reminder_id in reminder_ids}
        assert sorted(tag for tag in tags if tag in mine) == sorted(mine)  # una vez cada uno
        async with AsyncSession(db_engine) as check:
            statuses = (
                await check.scalars(select(Reminder.status).where(Reminder.id.in_(reminder_ids)))
            ).all()
        assert statuses == [ReminderStatus.SENT] * len(reminder_ids)
    finally:
        async with AsyncSession(db_engine) as cleanup:
            await cleanup.execute(delete(User).where(User.id == user_id))
            await cleanup.commit()


# ---------------------------------------------------------------------------
# Recordatorios que se repiten (ADR-042 D4b)
# ---------------------------------------------------------------------------


async def _seed_daily(session: AsyncSession, user_id: uuid.UUID, at: datetime) -> Reminder:
    reminder = await _seed_reminder(session, user_id=user_id, text="Pastilla", remind_at=at)
    reminder.recurrence = "RRULE:FREQ=DAILY"
    await session.flush()
    return reminder


async def _days_of(session: AsyncSession, series: Reminder) -> list[Reminder]:
    await session.refresh(series)
    rows = await session.execute(
        select(Reminder).where(Reminder.series_id == series.id).order_by(Reminder.remind_at)
    )
    return list(rows.scalars())


@pytest.mark.integration
async def test_a_repeating_reminder_pushes_every_day(db_session: AsyncSession) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session, time_zone="America/Argentina/Buenos_Aires")
    await seed_web_subscription(db_session, user.id)
    series = await _seed_daily(db_session, user.id, now)

    notifier = FakeNotifier()
    for at in (now, now + timedelta(minutes=1), now + timedelta(days=1)):
        await _async_dispatch_due_reminders(session=db_session, now=at, notifier=notifier)

    days = await _days_of(db_session, series)
    assert [(d.remind_at, d.status) for d in days] == [
        (now, ReminderStatus.SENT),
        (now + timedelta(days=1), ReminderStatus.SENT),
    ]
    assert (series.remind_at, series.status) == (now + timedelta(days=2), ReminderStatus.PENDING)
    # Los botones y el tag son los de cada día, no los de la serie.
    assert [m.tag for m in notifier.messages] == [f"reminder:{d.id}" for d in days]
    token = notifier.messages[0].action_token
    assert token is not None
    assert verify_push_action_token(token, settings=get_settings()).reminder_id == days[0].id


@pytest.mark.integration
async def test_a_long_outage_advances_the_series_without_pushing(db_session: AsyncSession) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    first = now - timedelta(days=3, hours=1)
    series = await _seed_daily(db_session, user.id, first)

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    assert notifier.calls == []
    assert [d.remind_at for d in await _days_of(db_session, series)] == [first]
    assert series.remind_at == first + timedelta(days=4)


@pytest.mark.integration
async def test_a_transient_failure_retries_with_the_same_tag(db_session: AsyncSession) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    series = await _seed_daily(db_session, user.id, now)

    failing = FakeNotifier(lambda targets: DeliveryReport(retry=len(targets)))
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=failing)
    assert await _days_of(db_session, series) == []
    assert (series.remind_at, series.status) == (now, ReminderStatus.PENDING)

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(
        session=db_session, now=now + timedelta(minutes=1), notifier=notifier
    )
    assert notifier.messages[0].tag == failing.messages[0].tag


@pytest.mark.integration
async def test_the_last_date_leaves_the_same_row_sent(db_session: AsyncSession) -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    series = await _seed_daily(db_session, user.id, now)
    series.recurrence = f"RRULE:FREQ=DAILY;UNTIL={now:%Y%m%dT%H%M%SZ}"
    await db_session.flush()

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    assert await _days_of(db_session, series) == []
    assert (series.status, series.recurrence) == (ReminderStatus.SENT, None)
    assert notifier.messages[0].tag == f"reminder:{series.id}"


@pytest.mark.integration
async def test_a_series_already_moved_to_tomorrow_is_not_dispatched(
    db_session: AsyncSession,
) -> None:
    """«Hecho» entre el listado y el lock: la serie sigue ``pending``, pero ya no está vencida."""
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    series = await _seed_daily(db_session, user.id, now + timedelta(days=1))

    notifier = FakeNotifier()
    tally = reminder_dispatch._Tally()
    await reminder_dispatch._dispatch_one(
        db_session, series.id, now=now, notifier=notifier, settings=get_settings(), tally=tally
    )

    assert (notifier.calls, tally.dispatched) == ([], 0)
    assert series.remind_at == now + timedelta(days=1)


@pytest.mark.integration
async def test_a_stored_rule_that_cannot_be_read_ends_the_series(db_session: AsyncSession) -> None:
    """Si diera error quedaría vencida para siempre, primera en la cola de todos."""
    now = datetime.now(UTC).replace(microsecond=0)
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    series = await _seed_daily(db_session, user.id, now)
    series.recurrence = "RRULE:FREQ=HOURLY"
    await db_session.flush()

    notifier = FakeNotifier()
    await _async_dispatch_due_reminders(session=db_session, now=now, notifier=notifier)

    await db_session.refresh(series)
    assert (series.status, series.recurrence) == (ReminderStatus.SENT, None)
    assert len(notifier.messages) == 1


@pytest.mark.integration
async def test_a_postponed_day_rings_at_its_new_hour_only(db_session: AsyncSession) -> None:
    """Pospuesto antes de sonar: ni a su hora ni dos veces, y la serie sigue igual."""
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    nine = datetime(2030, 3, 1, 12, 0, tzinfo=UTC)
    series = await _seed_daily(db_session, user.id, nine)
    moved = await ReminderStore(db_session, user.id).postpone(
        series.id,
        nine + timedelta(hours=1),
        occurrence_at=nine,
        now=nine - timedelta(minutes=5),
    )
    assert moved is not None
    notifier = FakeNotifier()

    async def run(at: datetime) -> int:
        return await _async_dispatch_due_reminders(session=db_session, now=at, notifier=notifier)

    assert [await run(nine), await run(nine + timedelta(hours=1))] == [0, 1]
    await db_session.refresh(series)
    assert (series.remind_at, series.status) == (nine + timedelta(days=1), ReminderStatus.PENDING)
