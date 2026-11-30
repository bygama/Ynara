"""``app/services/usage.py``: el día del tope y ``LlmUsageStore``.

- Unit (sin DB): ``usage_day`` y ``seconds_until_next_day`` cortan el día en
  ``APP_TIMEZONE`` (Buenos Aires, UTC-3), no en UTC.
- Integración (``integration``, DB de tests): el upsert suma sobre la misma fila
  ``(user_id, day, model)``, ``tokens_on`` suma todos los modelos del día (y cobra
  ``UNKNOWN_CALL_TOKENS`` por llamada con uso desconocido) y ``daily``
  ordena del día más nuevo al más viejo.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.schemas import CompletionResult
from app.llm.usage import UsageTally
from app.models.llm_usage import MODEL_NAME_MAX_LENGTH, LlmUsageDaily
from app.models.user import User
from app.services.usage import (
    UNKNOWN_CALL_TOKENS,
    LlmUsageStore,
    seconds_until_next_day,
    usage_day,
)

# ---------- unit: el día ----------


def test_usage_day_is_the_buenos_aires_date() -> None:
    # 02:30 UTC del 1/12 son las 23:30 del 30/11 en Buenos Aires.
    assert usage_day(datetime(2026, 12, 1, 2, 30, tzinfo=UTC)) == date(2026, 11, 30)
    assert usage_day(datetime(2026, 12, 1, 3, 0, tzinfo=UTC)) == date(2026, 12, 1)


def test_seconds_until_next_day() -> None:
    # 23:30 en Buenos Aires: faltan 30 minutos.
    assert seconds_until_next_day(datetime(2026, 12, 1, 2, 30, tzinfo=UTC)) == 1800
    # Justo a la medianoche local: un día entero.
    assert seconds_until_next_day(datetime(2026, 12, 1, 3, 0, tzinfo=UTC)) == 86400


def test_seconds_until_next_day_is_at_least_one() -> None:
    almost = datetime(2026, 12, 1, 2, 59, 59, 999_999, tzinfo=UTC)
    assert seconds_until_next_day(almost) == 1


# ---------- integración: el store ----------


def _tally(*calls: tuple[str, int, int, bool]) -> UsageTally:
    tally = UsageTally()
    for model, prompt, completion, reported in calls:
        tally.add_result(
            CompletionResult(
                text="",
                finish_reason="stop",
                prompt_tokens=prompt,
                completion_tokens=completion,
                model_name=model,
                latency_ms=0.0,
                usage_reported=reported,
            )
        )
    return tally


async def _seed_user(session: AsyncSession) -> User:
    user = User()
    session.add(user)
    await session.flush()
    return user


@pytest.mark.integration
async def test_record_upserts_and_sums(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    store = LlmUsageStore(db_session)
    day = date(2026, 12, 10)

    await store.record(user_id=user.id, day=day, tally=_tally(("org/a", 100, 10, True)))
    await store.record(
        user_id=user.id,
        day=day,
        tally=_tally(("org/a", 50, 5, True), ("org/a", 0, 0, False), ("org/b", 7, 3, True)),
    )

    rows = {
        row.model: row
        for row in await db_session.scalars(
            select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id)
        )
    }
    assert set(rows) == {"org/a", "org/b"}
    a = rows["org/a"]
    assert (a.prompt_tokens, a.completion_tokens, a.calls, a.unknown_calls) == (150, 15, 3, 1)
    b = rows["org/b"]
    assert (b.prompt_tokens, b.completion_tokens, b.calls, b.unknown_calls) == (7, 3, 1, 0)

    # 175 informados + la estimación de la llamada sin uso.
    assert await store.tokens_on(user_id=user.id, day=day) == 175 + UNKNOWN_CALL_TOKENS
    assert await store.tokens_on(user_id=user.id, day=date(2026, 12, 11)) == 0
    assert await store.tokens_on(user_id=uuid.uuid4(), day=day) == 0


@pytest.mark.integration
async def test_record_with_empty_tally_writes_nothing(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    await LlmUsageStore(db_session).record(
        user_id=user.id, day=date(2026, 12, 10), tally=UsageTally()
    )
    count = await db_session.scalars(select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id))
    assert list(count) == []


@pytest.mark.integration
async def test_record_truncates_a_long_model_name(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    long_name = "m" * (MODEL_NAME_MAX_LENGTH + 50)
    await LlmUsageStore(db_session).record(
        user_id=user.id, day=date(2026, 12, 10), tally=_tally((long_name, 1, 1, True))
    )
    row = await db_session.scalar(select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id))
    assert row is not None
    assert row.model == long_name[:MODEL_NAME_MAX_LENGTH]


@pytest.mark.integration
async def test_daily_orders_newest_day_first_then_biggest_spend(db_session: AsyncSession) -> None:
    small = await _seed_user(db_session)
    big = await _seed_user(db_session)
    store = LlmUsageStore(db_session)
    old_day, new_day = date(2026, 12, 10), date(2026, 12, 11)
    await store.record(user_id=small.id, day=new_day, tally=_tally(("org/a", 10, 1, True)))
    await store.record(user_id=big.id, day=new_day, tally=_tally(("org/a", 900, 90, True)))
    await store.record(user_id=big.id, day=old_day, tally=_tally(("org/a", 5, 5, True)))
    await store.record(user_id=big.id, day=date(2026, 12, 9), tally=_tally(("org/a", 1, 1, True)))

    ours = {small.id, big.id}
    rows = [row for row in await store.daily(since=old_day) if row.user_id in ours]
    assert [(row.day, row.user_id) for row in rows] == [
        (new_day, big.id),
        (new_day, small.id),
        (old_day, big.id),
    ]


@pytest.mark.integration
async def test_usage_rows_go_with_the_user(db_session: AsyncSession) -> None:
    """``ON DELETE CASCADE``: el borrado de cuenta se lleva su uso."""
    user = await _seed_user(db_session)
    await LlmUsageStore(db_session).record(
        user_id=user.id, day=date(2026, 12, 10), tally=_tally(("org/a", 1, 1, True))
    )
    await db_session.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": str(user.id)})
    remaining = await db_session.scalar(
        select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id)
    )
    assert remaining is None
