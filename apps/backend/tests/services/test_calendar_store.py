"""Tests de integración de ``CalendarEventStore`` (Fase E, ADR-021).

Todos ``integration`` (tocan la DB de tests dedicada vía ``db_session``). Patrón de
siembra de ``test_events.py`` (flush sin commit; el savepoint del fixture limpia).

Cubren:
- ``create_event`` escribe el evento del user correcto (aislamiento por user_id).
- ``create_event`` devuelve un dict serializable sin metadata interna (no user_id).
- ``create_event`` es IDEMPOTENTE: re-crear el mismo evento NO inserta otra fila.
- Dos eventos legítimamente distintos sí crean dos filas.
- ``list_events`` filtra por ventana + user_id, ordena por start_at ASC.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import EventStatus
from app.models.calendar_event import CalendarEvent
from app.models.user import User
from app.schemas.calendar_event import EventCreate
from app.services.calendar import CalendarEventStore
from tests.ordering_helpers import ids_en_desorden

pytestmark = pytest.mark.integration


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


def _dt(iso: str) -> datetime:
    return datetime.fromisoformat(iso)


async def _count_events(session: AsyncSession, user_id: UUID) -> int:
    return (
        await session.scalar(
            select(func.count()).select_from(CalendarEvent).where(CalendarEvent.user_id == user_id)
        )
    ) or 0


# ---------------------------------------------------------------------------
# create_event
# ---------------------------------------------------------------------------


async def test_create_event_writes_for_correct_user(db_session: AsyncSession) -> None:
    """``create_event`` persiste el evento atado al user_id del store."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)

    result = await store.create_event(
        EventCreate(
            title="Reunión",
            start_at=_dt("2026-06-22T14:00:00+00:00"),
            duration_min=45,
            location="Oficina",
        )
    )

    # Dict serializable, sin metadata interna (mismo contrato que CalendarEventOut).
    assert result["title"] == "Reunión"
    assert result["duration_min"] == 45
    assert result["status"] == EventStatus.CONFIRMED.value
    assert "user_id" not in result

    # Persistido para el user correcto.
    persisted = await db_session.get(CalendarEvent, result["id"])
    assert persisted is not None
    assert persisted.user_id == user.id
    assert persisted.status == EventStatus.CONFIRMED


async def test_create_event_isolated_by_user(db_session: AsyncSession) -> None:
    """El evento de A no aparece para B; cada store solo escribe su user."""
    user_a = await _seed_user(db_session)
    user_b = await _seed_user(db_session)

    store_a = CalendarEventStore(db_session, user_a.id)
    await store_a.create_event(
        EventCreate(title="De A", start_at=_dt("2026-06-22T09:00:00+00:00"), duration_min=30)
    )

    assert await _count_events(db_session, user_a.id) == 1
    assert await _count_events(db_session, user_b.id) == 0


async def test_create_event_is_idempotent(db_session: AsyncSession) -> None:
    """Re-crear el MISMO evento (tupla natural) NO inserta otra fila (idempotencia).

    Esta es la garantía que vuelve segura la pasada async del agente ante un retry de
    Celery: el mismo turno -> el mismo create_event -> no se agenda dos veces.
    """
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)

    payload = EventCreate(
        title="Dentista",
        start_at=_dt("2026-06-23T10:00:00+00:00"),
        duration_min=60,
    )

    first = await store.create_event(payload)
    second = await store.create_event(payload)

    # Mismo id devuelto (la 2da no insertó: devolvió el existente).
    assert first["id"] == second["id"]
    # Solo la primera insertó: un «deshacer» de la segunda no borra la fila previa.
    assert first["created"] is True
    assert second["created"] is False
    # Una sola fila en la DB.
    assert await _count_events(db_session, user.id) == 1


async def test_a_cancelled_or_one_time_event_is_not_the_same_as_a_series(
    db_session: AsyncSession,
) -> None:
    """La regla es parte de la tupla, y uno cancelado no frena un alta."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    once = EventCreate(title="Dentista", start_at=_dt("2026-06-23T10:00:00+00:00"), duration_min=60)
    weekly = EventCreate(
        title="Dentista",
        start_at=_dt("2026-06-23T10:00:00+00:00"),
        duration_min=60,
        time_zone="America/Argentina/Buenos_Aires",
        recurrence=["RRULE:FREQ=WEEKLY"],
    )

    first = await store.create_event(once)
    assert (await store.create_event(weekly))["created"] is True
    assert (await store.create_event(weekly))["created"] is False

    row = await db_session.get(CalendarEvent, first["id"])
    assert row is not None
    row.status = EventStatus.CANCELLED
    await db_session.flush()
    assert (await store.create_event(once))["created"] is True


async def test_another_place_or_a_whole_day_is_not_the_same_event(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    base = EventCreate(title="Feria", start_at=_dt("2026-06-23T03:00:00+00:00"), duration_min=1440)
    for change in ({}, {"location": "Palermo"}, {"location": "Tigre"}, {"all_day": True}):
        payload = base.model_copy(update=change)
        assert (await store.create_event(payload))["created"] is True
        assert (await store.create_event(payload))["created"] is False
    assert await _count_events(db_session, user.id) == 4


async def test_create_event_distinct_events_create_two_rows(db_session: AsyncSession) -> None:
    """Dos eventos con tupla natural distinta crean dos filas (no colapsan)."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)

    await store.create_event(
        EventCreate(title="A", start_at=_dt("2026-06-22T09:00:00+00:00"), duration_min=30)
    )
    await store.create_event(
        EventCreate(title="B", start_at=_dt("2026-06-22T11:00:00+00:00"), duration_min=30)
    )

    assert await _count_events(db_session, user.id) == 2


async def test_idempotency_does_not_collapse_across_users(db_session: AsyncSession) -> None:
    """Dos usuarios con el MISMO evento NO colapsan (el dedupe filtra por user_id)."""
    user_a = await _seed_user(db_session)
    user_b = await _seed_user(db_session)

    payload = EventCreate(
        title="Standup", start_at=_dt("2026-06-22T09:00:00+00:00"), duration_min=15
    )
    await CalendarEventStore(db_session, user_a.id).create_event(payload)
    await CalendarEventStore(db_session, user_b.id).create_event(payload)

    assert await _count_events(db_session, user_a.id) == 1
    assert await _count_events(db_session, user_b.id) == 1


# ---------------------------------------------------------------------------
# list_events
# ---------------------------------------------------------------------------


async def test_list_events_filters_window_and_orders_asc(db_session: AsyncSession) -> None:
    """``list_events`` trae solo los del user en la ventana, ordenados por start_at ASC."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)

    await store.create_event(
        EventCreate(title="Tarde", start_at=_dt("2026-06-22T18:00:00+00:00"), duration_min=30)
    )
    await store.create_event(
        EventCreate(title="Temprano", start_at=_dt("2026-06-22T08:00:00+00:00"), duration_min=30)
    )
    # Fuera de la ventana (día siguiente): no debe aparecer.
    await store.create_event(
        EventCreate(title="Otro día", start_at=_dt("2026-06-23T08:00:00+00:00"), duration_min=30)
    )

    events, _ = await store.list_events(
        _dt("2026-06-22T00:00:00+00:00"), _dt("2026-06-23T00:00:00+00:00")
    )

    titles = [e["title"] for e in events]
    assert titles == ["Temprano", "Tarde"]


async def test_list_events_includes_what_is_in_progress(db_session: AsyncSession) -> None:
    """Un viaje de lunes a viernes sale al preguntar por el miércoles; el tope no lo prefiere."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    for title, start, minutes in (
        ("Viaje", "2026-06-22T12:00:00+00:00", 4 * 1440),
        # Termina justo cuando empieza la ventana.
        ("Congreso", "2026-06-23T00:00:00+00:00", 1440),
        ("Dentista", "2026-06-24T15:00:00+00:00", 30),
    ):
        await store.create_event(
            EventCreate(title=title, start_at=_dt(start), duration_min=minutes)
        )
    # En curso con el final de la regla ya pasado.
    trip = _weekly("Gira", "2026-06-02T12:00:00+00:00")
    trip.duration_min = 5 * 1440
    trip.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260616"]
    await store.create_event(trip)
    window = _dt("2026-06-24T00:00:00+00:00"), _dt("2026-06-25T00:00:00+00:00")

    events, cut = await store.list_events(*window)
    first, first_cut = await store.list_events(*window, limit=1)
    sunday, _ = await store.list_events(
        _dt("2026-06-21T00:00:00+00:00"), _dt("2026-06-21T06:00:00+00:00")
    )

    assert [e["title"] for e in events] == ["Viaje", "Dentista"]
    assert events[0]["start_at"] == "2026-06-22T12:00:00Z"
    assert cut is False
    assert ([e["title"] for e in first], first_cut) == (["Dentista"], True)
    assert [(e["title"], e["start_at"]) for e in sunday] == [("Gira", "2026-06-16T12:00:00Z")]


async def test_list_events_counts_whole_days_from_midnight(db_session: AsyncSession) -> None:
    """Guardado a las 9, el de día completo termina a la medianoche de su huso."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    for title, start, minutes, zone in (
        ("Feriado", "2026-06-23T09:00:00-03:00", 1440, "America/Argentina/Buenos_Aires"),
        ("Viaje", "2026-06-22T09:00:00-03:00", 3 * 1440, "America/Argentina/Buenos_Aires"),
        # Dura 25 horas: termina a las 4 UTC del 5.
        ("Cambio de hora", "2026-04-04T00:00:00-03:00", 1440, "America/Santiago"),
    ):
        await store.create_event(
            EventCreate(
                title=title,
                start_at=_dt(start),
                duration_min=minutes,
                time_zone=zone,
                all_day=True,
            )
        )

    async def _titles(start: str, end: str) -> tuple[list[object], bool]:
        events, cut = await store.list_events(_dt(start), _dt(end), limit=1)
        return [event["title"] for event in events], cut

    wednesday = await _titles("2026-06-24T00:00:00-03:00", "2026-06-25T00:00:00-03:00")
    extra_hour = await _titles("2026-04-05T03:30:00+00:00", "2026-04-05T04:00:00+00:00")
    assert wednesday == (["Viaje"], False)
    assert extra_hour == (["Cambio de hora"], False)


def _weekly(title: str, start: str, *lines: str) -> EventCreate:
    return EventCreate(
        title=title,
        start_at=_dt(start),
        duration_min=60,
        time_zone="America/Argentina/Buenos_Aires",
        recurrence=["RRULE:FREQ=WEEKLY;BYDAY=TU", *lines],
    )


async def test_list_events_includes_a_series_that_started_before(db_session: AsyncSession) -> None:
    """Una serie sale en la ventana de cualquiera de sus fechas, con esa fecha."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    await store.create_event(_weekly("Inglés", "2026-11-03T21:00:00+00:00"))
    # Salteada ese día, terminada antes o de otro día: no van.
    await store.create_event(_weekly("Yoga", "2026-11-03T12:00:00+00:00", "EXDATE:20261229"))
    ended = _weekly("Curso", "2026-11-03T13:00:00+00:00")
    ended.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201"]
    await store.create_event(ended)
    await store.create_event(
        EventCreate(title="Dentista", start_at=_dt("2026-12-29T23:00:00+00:00"), duration_min=30)
    )
    other = await _seed_user(db_session)
    await CalendarEventStore(db_session, other.id).create_event(
        _weekly("De otro", "2026-11-03T21:00:00+00:00")
    )

    tuesday, _ = await store.list_events(
        _dt("2026-12-29T00:00:00-03:00"), _dt("2026-12-30T00:00:00-03:00")
    )
    wednesday, _ = await store.list_events(
        _dt("2026-12-30T00:00:00-03:00"), _dt("2026-12-31T00:00:00-03:00")
    )

    assert [(e["title"], e["start_at"]) for e in tuesday] == [
        ("Inglés", "2026-12-29T21:00:00Z"),
        ("Dentista", "2026-12-29T23:00:00Z"),
    ]
    assert "dates" not in tuesday[0]
    assert wednesday == []


async def test_list_events_gives_the_dates_of_a_series_and_respects_the_limit(
    db_session: AsyncSession,
) -> None:
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    await store.create_event(_weekly("Inglés", "2026-11-03T21:00:00+00:00"))
    await store.create_event(
        EventCreate(title="Dentista", start_at=_dt("2026-12-28T12:00:00+00:00"), duration_min=30)
    )
    window = _dt("2026-12-28T00:00:00-03:00"), _dt("2027-01-06T00:00:00-03:00")

    events, cut = await store.list_events(*window)

    assert [e["title"] for e in events] == ["Dentista", "Inglés"]
    assert events[1]["dates"] == ["2026-12-29T21:00:00Z", "2027-01-05T21:00:00Z"]
    assert cut is False
    first, cut = await store.list_events(*window, limit=1)
    assert [e["title"] for e in first] == ["Dentista"]
    assert cut is True
    long, _ = await store.list_events(window[0], _dt("9999-01-01T00:00:00+00:00"))
    assert len(long[1]["dates"]) == 14
    assert long[1]["more_dates"] is True


async def test_ended_series_do_not_push_out_a_live_one(db_session: AsyncSession) -> None:
    """Un final ya pasado no ocupa lugar; uno del día anterior, o con una fecha suelta, sí."""
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    await store.create_event(_weekly("Gimnasio", "2026-01-06T21:00:00+00:00"))
    kept = _weekly("Con fecha suelta", "2026-01-06T22:00:00+00:00")
    kept.recurrence = ["RRULE:FREQ=WEEKLY;UNTIL=20260301", "RDATE:20261229T220000Z"]
    await store.create_event(kept)
    # Honolulu: su martes 28 termina el miércoles 29 en UTC, dentro de la ventana.
    west = _weekly("Oeste", "2026-01-06T20:00:00+00:00")
    west.time_zone = "Pacific/Honolulu"
    west.recurrence = ["RRULE:FREQ=DAILY;UNTIL=20261228"]
    west.start_at = _dt("2026-01-06T20:00:00-10:00")
    await store.create_event(west)
    for n in range(60):
        ended = _weekly(f"Cursada {n}", "2026-03-03T13:00:00+00:00")
        ended.recurrence = [f"RRULE:FREQ=WEEKLY;UNTIL=2026{'0701' if n % 2 else '0701T130000Z'}"]
        await store.create_event(ended)

    events, cut = await store.list_events(
        _dt("2026-12-29T00:00:00+00:00"), _dt("2026-12-30T00:00:00+00:00")
    )

    assert [e["title"] for e in events] == ["Oeste", "Gimnasio", "Con fecha suelta"]
    assert cut is False


async def test_has_more_events_only_counts_own_events(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    other = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    event = EventCreate(title="X", start_at=_dt("2027-01-20T12:00:00+00:00"), duration_min=30)
    await CalendarEventStore(db_session, other.id).create_event(event)
    window = _dt("2026-12-28T00:00:00-03:00"), _dt("2027-01-01T00:00:00-03:00")
    assert await store.has_more_events(*window) is False

    await store.create_event(event)

    assert await store.has_more_events(*window) is True
    assert await store.has_more_events(window[0], _dt("2027-01-20T12:00:01+00:00")) is False


async def test_has_more_events_counts_a_series_that_falls_later(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    store = CalendarEventStore(db_session, user.id)
    window = _dt("2026-12-28T00:00:00-03:00"), _dt("2027-01-01T00:00:00-03:00")
    # Cae en la ventana: ya salió en la lista, que siga después no es novedad.
    await store.create_event(_weekly("Inglés", "2026-11-03T21:00:00+00:00"))
    assert await store.has_more_events(*window) is False

    monthly = _weekly("Control", "2026-01-20T12:00:00+00:00")
    monthly.recurrence = ["RRULE:FREQ=MONTHLY"]
    await store.create_event(monthly)

    assert await store.has_more_events(*window) is True


async def test_list_events_isolated_by_user(db_session: AsyncSession) -> None:
    """``list_events`` del user A no devuelve eventos de B."""
    user_a = await _seed_user(db_session)
    user_b = await _seed_user(db_session)

    await CalendarEventStore(db_session, user_b.id).create_event(
        EventCreate(title="De B", start_at=_dt("2026-06-22T10:00:00+00:00"), duration_min=30)
    )

    events, _ = await CalendarEventStore(db_session, user_a.id).list_events(
        _dt("2026-06-22T00:00:00+00:00"), _dt("2026-06-23T00:00:00+00:00")
    )
    assert events == []


async def test_list_all_desempata_por_id_y_pagina_sin_repetir(db_session: AsyncSession) -> None:
    """Eventos a la misma hora: salen por ``id`` y las páginas no saltean ni repiten."""
    user = await _seed_user(db_session)
    ids = ids_en_desorden()
    for event_id in ids:
        db_session.add(
            CalendarEvent(
                id=event_id,
                user_id=user.id,
                title="Empatado",
                start_at=_dt("2026-06-22T10:00:00+00:00"),
                duration_min=30,
                status=EventStatus.CONFIRMED,
            )
        )
        await db_session.flush()
    store = CalendarEventStore(db_session, user.id)

    pages = [await store.list_all(limit=2, offset=offset) for offset in (0, 2, 4)]

    assert [UUID(str(e["id"])) for page in pages for e in page] == sorted(ids)
