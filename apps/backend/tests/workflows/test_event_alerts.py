"""Tests del aviso antes de un evento (``dispatch_event_alerts``, ADR-042)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy.dialects.postgresql import asyncpg
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.recurrence import event_starts
from app.core.token_store import InMemoryTokenStore, TokenStoreUnavailableError
from app.enums import EventStatus
from app.models.calendar_event import CalendarEvent
from app.services.notifications import DeliveryReport
from app.services.preferences import EVENTS_LEAD_CHOICES, EVENTS_LEAD_DEFAULT
from app.workflows import event_alerts
from app.workflows.event_alerts import (
    _CLAIM_TTL_S,
    _async_dispatch_event_alerts,
    alert_window,
    claim_key,
    dispatch_event_alerts,
    event_message,
    lead_text,
    minutes_until,
)
from tests.workflows.push_fakes import FakeNotifier, seed_user, seed_web_subscription

_NOW = datetime(2026, 12, 16, 18, 20, tzinfo=UTC)


class TestTaskWrapper:
    def test_does_not_propagate_if_async_raises(self) -> None:
        with (
            patch(
                "app.workflows.event_alerts._async_dispatch_event_alerts", new_callable=AsyncMock
            ) as mock_async,
            patch("app.workflows.event_alerts.logger.error") as mock_log,
        ):
            mock_async.side_effect = RuntimeError("caido")
            assert dispatch_event_alerts() is None
            mock_log.assert_called_once()


def test_message_follows_the_contract() -> None:
    event_id = uuid.uuid4()
    start = datetime(2026, 12, 16, 18, 30, tzinfo=UTC)
    message = event_message(event_id, "Dentista", start, now=start - timedelta(minutes=10))
    assert (message.title, message.body, message.url, message.tag) == (
        "Dentista",
        "En 10 minutos · 18:30",
        f"/agenda?evento={event_id}",
        f"event:{event_id}",
    )
    assert message.ttl == 600  # el servicio de push lo guarda hasta que empieza


@pytest.mark.parametrize(
    ("left", "text"),
    [
        (timedelta(minutes=60, seconds=59), "En 1 hora"),
        (timedelta(minutes=60), "En 1 hora"),
        (timedelta(minutes=59), "En 59 minutos"),
        (timedelta(minutes=10), "En 10 minutos"),
        (timedelta(minutes=4, seconds=40), "En 5 minutos"),
        (timedelta(minutes=2), "En 2 minutos"),
        (timedelta(seconds=90), "En 2 minutos"),
        (timedelta(minutes=1), "En 1 minuto"),
        (timedelta(seconds=30), "En 1 minuto"),
        (timedelta(seconds=29), "Ahora"),
        (timedelta(0), "Ahora"),
    ],
)
def test_lead_text_says_the_real_minutes(left: timedelta, text: str) -> None:
    assert lead_text(minutes_until(_NOW + left, _NOW)) == text


@pytest.mark.parametrize("lead", EVENTS_LEAD_CHOICES)
def test_each_lead_alerts_on_its_minute(lead: int) -> None:
    """A ``lead`` minutos ya entra; un minuto antes, todavía no."""
    start = _NOW + timedelta(minutes=lead)

    def starts(at: datetime) -> list[datetime]:
        return event_starts(start, None, tz="UTC", from_dt=at, to_dt=at + alert_window(lead))

    assert starts(_NOW) == [start]
    assert starts(_NOW - timedelta(minutes=1)) == []


def test_the_claim_outlives_the_longest_window() -> None:
    assert _CLAIM_TTL_S > alert_window(max(EVENTS_LEAD_CHOICES)).total_seconds()


async def test_sql_limits_each_owner_by_their_lead() -> None:
    """Las dos consultas cortan por la anticipación guardada; lo que no se reconoce, 10."""
    result = MagicMock()
    result.all.return_value = []
    db = MagicMock()
    db.execute = AsyncMock(return_value=result)
    await _async_dispatch_event_alerts(
        session=db, now=_NOW, notifier=FakeNotifier(), store=InMemoryTokenStore()
    )
    assert db.execute.await_count == 2
    for call in db.execute.await_args_list:
        compiled = call.args[0].compile(
            dialect=asyncpg.dialect(), compile_kwargs={"literal_binds": True}
        )
        whens = " ".join(
            f"WHEN '{lead}' THEN '{_NOW + alert_window(lead)}'" for lead in EVENTS_LEAD_CHOICES
        )
        assert (
            "calendar_events.start_at < CASE (users.preferences ->> 'notify_events_lead_min') "
            f"{whens} ELSE '{_NOW + alert_window(EVENTS_LEAD_DEFAULT)}' END"
        ) in " ".join(str(compiled).split())


async def test_sql_shares_the_run_between_accounts() -> None:
    """Un tope por persona, y el primero de cada una antes que el segundo de ninguna."""
    result = MagicMock()
    result.all.return_value = []
    db = MagicMock()
    db.execute = AsyncMock(return_value=result)
    await _async_dispatch_event_alerts(
        session=db, now=_NOW, notifier=FakeNotifier(), store=InMemoryTokenStore()
    )
    once, series = (
        " ".join(
            str(
                call.args[0].compile(
                    dialect=asyncpg.dialect(), compile_kwargs={"literal_binds": True}
                )
            ).split()
        )
        for call in db.execute.await_args_list
    )
    window = "row_number() OVER (PARTITION BY calendar_events.user_id ORDER BY {}) AS place"
    assert window.format("calendar_events.start_at ASC, calendar_events.id") in once
    assert once.endswith("anon_1.place <= 20 ORDER BY anon_1.place, anon_1.start_at LIMIT 500")
    assert window.format("calendar_events.start_at DESC, calendar_events.id") in series
    assert series.endswith("anon_1.place <= 100 ORDER BY anon_1.place")
    for sql in (once, series):
        # Con el aviso apagado no ocupa lugar; sin la preferencia guardada está prendido.
        assert "(users.preferences ->> 'notify_events') IS DISTINCT FROM 'false'" in sql


async def test_the_series_of_one_account_share_a_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(event_alerts, "MAX_SERIES_COST", 40)
    starts = MagicMock(return_value=[])
    monkeypatch.setattr(event_alerts, "event_starts", starts)
    heavy, light = uuid.uuid4(), uuid.uuid4()
    rows = [
        SimpleNamespace(
            id=uuid.uuid4(),
            user_id=user_id,
            start_at=_NOW,
            recurrence=["RRULE:FREQ=DAILY"],
            event_zone="UTC",
            time_zone="UTC",
            preferences={},
        )
        for user_id in (heavy, heavy, heavy, heavy, light)
    ]
    db = MagicMock()
    db.execute = AsyncMock(side_effect=[MagicMock(all=lambda: []), MagicMock(all=lambda: rows)])
    await _async_dispatch_event_alerts(
        session=db, now=_NOW, notifier=FakeNotifier(), store=InMemoryTokenStore()
    )
    # Dos de 16 caracteres entran en 40; la otra cuenta no paga por la primera.
    assert starts.call_count == 3


@pytest.mark.parametrize(
    ("location", "body"),
    [
        ("Aula 3", "En 10 minutos · 18:30 · Aula 3"),
        (None, "En 10 minutos · 18:30"),
        ("", "En 10 minutos · 18:30"),
        ("   ", "En 10 minutos · 18:30"),
    ],
)
def test_the_body_carries_the_place_only_if_there_is_one(location: str | None, body: str) -> None:
    start = datetime(2026, 12, 16, 18, 30, tzinfo=UTC)
    message = event_message(
        uuid.uuid4(), "Clase", start, now=start - timedelta(minutes=10), location=location
    )
    assert message.body == body
    assert message.actions == ()
    assert message.action_token is None


def test_an_event_starting_now_keeps_a_one_minute_ttl() -> None:
    message = event_message(uuid.uuid4(), "Dentista", _NOW, now=_NOW)
    assert message.body == "Ahora · 18:20"
    assert message.ttl == 60


def test_claim_key_changes_when_the_event_moves() -> None:
    event_id = uuid.uuid4()
    assert claim_key(event_id, _NOW) != claim_key(event_id, _NOW + timedelta(hours=1))


async def _seed_event(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    title: str = "Dentista",
    start_at: datetime,
    status: EventStatus = EventStatus.CONFIRMED,
    all_day: bool = False,
    location: str | None = None,
) -> CalendarEvent:
    event = CalendarEvent(
        user_id=user_id,
        title=title,
        start_at=start_at,
        duration_min=30,
        status=status,
        all_day=all_day,
        location=location,
    )
    session.add(event)
    await session.flush()
    await session.refresh(event)
    return event


@pytest.mark.integration
async def test_alerts_once_for_events_ten_minutes_ahead(db_session: AsyncSession) -> None:
    user = await seed_user(db_session, time_zone="America/Argentina/Buenos_Aires")
    endpoint = await seed_web_subscription(db_session, user.id)
    soon = await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
    await _seed_event(db_session, user.id, title="Lejos", start_at=_NOW + timedelta(minutes=30))
    await _seed_event(
        db_session,
        user.id,
        title="Cancelado",
        start_at=_NOW + timedelta(minutes=10),
        status=EventStatus.CANCELLED,
    )
    await _seed_event(
        db_session,
        user.id,
        title="Todo el día",
        start_at=_NOW + timedelta(minutes=10),
        all_day=True,
    )

    store = InMemoryTokenStore()
    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=store
    )
    # Las corridas siguientes ven el mismo evento en la ventana: la marca no repite.
    again = [
        await _async_dispatch_event_alerts(
            session=db_session, now=_NOW + timedelta(minutes=m), notifier=notifier, store=store
        )
        for m in (1, 5, 10)
    ]

    assert (sent, again) == (1, [0, 0, 0])
    [(targets, message)] = notifier.calls
    assert [t.endpoint for t in targets] == [endpoint]
    assert message.title == "Dentista"
    assert message.body == "En 10 minutos · 15:30"  # hora de Buenos Aires
    assert message.tag == f"event:{soon.id}"


@pytest.mark.integration
@pytest.mark.parametrize(
    ("start", "alerts"),
    [
        (timedelta(0), True),  # empieza justo ahora: «Ahora»
        (timedelta(minutes=10, seconds=59), True),
        (timedelta(minutes=11), False),  # el borde de arriba es abierto
        (timedelta(seconds=-1), False),  # ya empezó
    ],
)
async def test_window_edges(db_session: AsyncSession, start: timedelta, alerts: bool) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + start)

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert sent == (1 if alerts else 0)


@pytest.mark.integration
async def test_a_lost_run_still_alerts_with_the_real_minutes(db_session: AsyncSession) -> None:
    """La corrida de 10 minutos antes no corrió: la de 7 minutos antes avisa «En 7 minutos»."""
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session,
        now=_NOW + timedelta(minutes=3),
        notifier=notifier,
        store=InMemoryTokenStore(),
    )
    assert sent == 1
    assert notifier.messages[0].body == "En 7 minutos · 18:30"


@pytest.mark.integration
async def test_an_event_created_five_minutes_before_alerts(db_session: AsyncSession) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=5))

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert sent == 1
    assert notifier.messages[0].body == "En 5 minutos · 18:25"


@pytest.mark.integration
async def test_the_alert_body_carries_the_event_place(db_session: AsyncSession) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10), location="Aula 3")

    notifier = FakeNotifier()
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert notifier.messages[0].body == "En 10 minutos · 18:30 · Aula 3"


@pytest.mark.integration
async def test_a_failed_send_releases_the_mark_and_the_next_run_retries(
    db_session: AsyncSession,
) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
    store = InMemoryTokenStore()

    def _boom(targets: object) -> DeliveryReport:
        raise RuntimeError("se cayó la red")

    failed = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=FakeNotifier(_boom), store=store
    )
    notifier = FakeNotifier()
    retried = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW + timedelta(minutes=1), notifier=notifier, store=store
    )

    assert (failed, retried) == (0, 1)
    assert notifier.messages[0].body == "En 9 minutos · 18:30"


@pytest.mark.integration
async def test_only_transient_failures_release_the_mark(db_session: AsyncSession) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    event = await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
    store = InMemoryTokenStore()

    transient = FakeNotifier(lambda targets: DeliveryReport(retry=len(targets)))
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=transient, store=store
    )
    assert not await store.has_flag(claim_key(event.id, event.start_at))

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW + timedelta(minutes=1), notifier=notifier, store=store
    )
    assert sent == 1


@pytest.mark.integration
async def test_a_sent_alert_keeps_the_mark(db_session: AsyncSession) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    event = await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
    store = InMemoryTokenStore()

    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=FakeNotifier(), store=store
    )
    assert await store.has_flag(claim_key(event.id, event.start_at))


@pytest.mark.integration
async def test_notify_events_off_or_no_subscription_sends_nothing(
    db_session: AsyncSession,
) -> None:
    muted = await seed_user(db_session, preferences={"notify_events": False})
    await seed_web_subscription(db_session, muted.id)
    await _seed_event(db_session, muted.id, start_at=_NOW + timedelta(minutes=10))
    no_device = await seed_user(db_session)
    await _seed_event(db_session, no_device.id, start_at=_NOW + timedelta(minutes=10))

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert sent == 0
    assert notifier.calls == []


@pytest.mark.integration
async def test_without_redis_nothing_is_sent(db_session: AsyncSession) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))

    class _NoRedis(InMemoryTokenStore):
        async def claim_flag(self, key: str, *, ttl_seconds: int) -> bool:
            raise TokenStoreUnavailableError("token store no disponible")

    notifier = FakeNotifier()
    sent = await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=_NoRedis()
    )
    assert sent == 0
    assert notifier.calls == []


@pytest.mark.integration
async def test_each_person_gets_their_own_lead(db_session: AsyncSession) -> None:
    """A 40 minutos avisa solo a quien pidió una hora; un repetido, también."""
    notifier = FakeNotifier()
    for name, lead in (("hora", 60), ("media", 30), ("raro", "60 minutos"), ("nada", None)):
        user = await seed_user(db_session)
        user.preferences = {} if lead is None else {"notify_events_lead_min": lead}
        await seed_web_subscription(db_session, user.id)
        at = _NOW + timedelta(minutes=40)
        await _seed_event(db_session, user.id, title=name, start_at=at)
        weekly = await _seed_event(
            db_session, user.id, title=f"{name} semanal", start_at=at - timedelta(days=7)
        )
        weekly.recurrence = ["RRULE:FREQ=WEEKLY"]
    await db_session.flush()

    store = InMemoryTokenStore()
    await _async_dispatch_event_alerts(session=db_session, now=_NOW, notifier=notifier, store=store)
    assert sorted(m.title for m in notifier.messages) == ["hora", "hora semanal"]
    # Quince minutos después le toca al de media hora, y la marca frena al que ya avisó.
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW + timedelta(minutes=15), notifier=notifier, store=store
    )
    assert sorted(m.title for m in notifier.messages) == [
        "hora",
        "hora semanal",
        "media",
        "media semanal",
    ]


@pytest.mark.integration
async def test_one_account_cannot_take_the_whole_run(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.workflows.event_alerts.MAX_SERIES", 1)
    for _ in range(2):
        user = await seed_user(db_session)
        await seed_web_subscription(db_session, user.id)
        for _ in range(3):
            event = await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
            event.recurrence = ["RRULE:FREQ=DAILY"]
    await db_session.flush()
    notifier = FakeNotifier()
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert len(notifier.messages) == 2


@pytest.mark.integration
async def test_a_full_agenda_does_not_delay_the_others(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(event_alerts, "BATCH_SIZE", 3)
    monkeypatch.setattr(event_alerts, "MAX_ONCE_PER_USER", 2)
    busy, calm = await seed_user(db_session), await seed_user(db_session)
    for user in (busy, calm):
        await seed_web_subscription(db_session, user.id)
    for minutes in range(1, 6):
        await _seed_event(db_session, busy.id, start_at=_NOW + timedelta(minutes=minutes))
    await _seed_event(db_session, calm.id, title="Tranqui", start_at=_NOW + timedelta(minutes=9))
    notifier = FakeNotifier()
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert sorted(m.title for m in notifier.messages) == ["Dentista", "Dentista", "Tranqui"]


@pytest.mark.integration
async def test_every_repetition_alerts_once(db_session: AsyncSession) -> None:
    user = await seed_user(db_session, time_zone="America/Argentina/Buenos_Aires")
    await seed_web_subscription(db_session, user.id)
    event = await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))
    event.recurrence = ["RRULE:FREQ=WEEKLY"]
    event.time_zone = "America/Argentina/Buenos_Aires"
    # Cancelado y de otro día de la semana: no avisan.
    other = await _seed_event(
        db_session, user.id, title="Otro día", start_at=_NOW - timedelta(days=1, minutes=-10)
    )
    other.recurrence = ["RRULE:FREQ=WEEKLY"]
    off = await _seed_event(
        db_session, user.id, start_at=_NOW - timedelta(days=7), status=EventStatus.CANCELLED
    )
    off.recurrence = ["RRULE:FREQ=DAILY"]
    await db_session.flush()

    store = InMemoryTokenStore()
    notifier = FakeNotifier()
    for at in (
        _NOW,
        _NOW + timedelta(minutes=1),
        _NOW + timedelta(days=7),
        _NOW + timedelta(days=7, minutes=1),
    ):
        await _async_dispatch_event_alerts(
            session=db_session, now=at, notifier=notifier, store=store
        )

    assert [(m.title, m.body) for m in notifier.messages] == [
        ("Dentista", "En 10 minutos · 15:30"),
        ("Dentista", "En 10 minutos · 15:30"),
    ]


@pytest.mark.integration
@pytest.mark.parametrize(
    "rule", ["RRULE:FREQ=MINUTELY", "RRULE:FREQ=DAILY;INTERVAL=0", "RRULE:FREQ=MONTHLY;INTERVAL=0"]
)
async def test_an_odd_rule_does_not_stop_the_rest(db_session: AsyncSession, rule: str) -> None:
    user = await seed_user(db_session)
    await seed_web_subscription(db_session, user.id)
    odd = await _seed_event(db_session, user.id, title="Rara", start_at=_NOW - timedelta(days=1))
    odd.recurrence = [rule]
    await _seed_event(db_session, user.id, start_at=_NOW + timedelta(minutes=10))

    notifier = FakeNotifier()
    await _async_dispatch_event_alerts(
        session=db_session, now=_NOW, notifier=notifier, store=InMemoryTokenStore()
    )
    assert [m.title for m in notifier.messages] == ["Dentista"]
