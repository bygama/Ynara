"""``app/services/usage.py``: el día del tope y ``LlmUsageStore``.

- Unit (sin DB): ``usage_day`` y ``seconds_until_next_day`` cortan el día en
  ``APP_TIMEZONE`` (Buenos Aires, UTC-3), no en UTC.
- Unit: una llamada con uso desconocido se cobra el contexto más grande de los alias.
- Integración (``integration``, DB de tests): el upsert suma sobre la misma fila
  ``(user_id, day, model)``, ``tokens_on`` suma todos los modelos del día (y cobra
  ``unknown_call_tokens()`` por llamada con uso desconocido), ``daily`` ordena del día
  más nuevo al más viejo, los contadores no aceptan negativos y el chequeo del tope
  espera el turno en curso del mismo usuario (no el de otro).
"""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.llm.config import load_llm_config
from app.llm.pricing import MODEL_PRICES, cost_micros
from app.llm.schemas import CompletionResult
from app.llm.usage import UsageTally
from app.models.llm_usage import MODEL_NAME_MAX_LENGTH, LlmUsageDaily
from app.models.user import User
from app.services.usage import (
    DailyLimitCheck,
    DaySpend,
    LlmUsageStore,
    TurnInProgressError,
    over_daily_limit,
    seconds_until_next_day,
    unknown_call_tokens,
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


def test_unknown_call_costs_the_biggest_context() -> None:
    contexts = [model.context_tokens for model in load_llm_config().models.values()]
    assert unknown_call_tokens() == max(contexts)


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
    assert await store.tokens_on(user_id=user.id, day=day) == 175 + unknown_call_tokens()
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
async def test_daily_brings_the_premium_until_of_each_user(db_session: AsyncSession) -> None:
    free = await _seed_user(db_session)
    premium = await _seed_user(db_session)
    premium.premium_until = datetime(2027, 1, 10, 12, 0, tzinfo=UTC)
    await db_session.flush()
    store = LlmUsageStore(db_session)
    day = date(2026, 12, 10)
    for user in (free, premium):
        await store.record(user_id=user.id, day=day, tally=_tally(("org/a", 10, 1, True)))

    until = {row.user_id: row.premium_until for row in await store.daily(since=day)}

    assert until[free.id] is None
    assert until[premium.id] == premium.premium_until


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


@pytest.mark.integration
async def test_counters_reject_negatives(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    columns = (
        "prompt_tokens",
        "completion_tokens",
        "calls",
        "unknown_calls",
        "cache_read_tokens",
        "cache_write_tokens",
        "cost_micros",
    )
    for column in columns:
        with pytest.raises(IntegrityError, match=f"ck_llm_usage_daily_{column}_non_negative"):
            async with db_session.begin_nested():
                db_session.add(
                    LlmUsageDaily(
                        user_id=user.id, day=date(2026, 12, 10), model="org/a", **{column: -1}
                    )
                )
                await db_session.flush()


@pytest.mark.integration
async def test_limit_check_waits_for_the_running_turn_of_the_same_user(
    db_engine: AsyncEngine,
) -> None:
    """Dos turnos del mismo usuario: el segundo chequea recién cuando el primero commitea.

    Así ve el uso del primero y no pasan juntos el tope. Si el primero no termina a
    tiempo, el segundo se rinde (``TurnInProgressError``). El turno de otro usuario no
    espera. Conexiones reales (no la sesión con savepoint del fixture), así que el
    usuario se commitea y se borra al final.
    """
    maker = async_sessionmaker(db_engine, expire_on_commit=False)
    limit = 1000
    async with maker() as first, maker() as second, maker() as impatient, maker() as stranger:
        user = User()
        first.add(user)
        await first.flush()
        waiting: asyncio.Task[DailyLimitCheck] | None = None
        try:
            check = await over_daily_limit(first, user_id=user.id, limit=limit)
            assert check.reached is False

            with pytest.raises(TurnInProgressError):
                await over_daily_limit(impatient, user_id=user.id, limit=limit, wait_seconds=0.3)
            other = await over_daily_limit(
                stranger, user_id=uuid.uuid4(), limit=limit, wait_seconds=0.0
            )
            assert other.reached is False

            waiting = asyncio.create_task(
                over_daily_limit(second, user_id=user.id, limit=limit, wait_seconds=10)
            )
            await LlmUsageStore(first).record(
                user_id=user.id,
                day=usage_day(check.now),
                tally=_tally(("org/a", 900, 200, True)),
            )
            await first.commit()
            # Consiguió el lock después del commit y vio el uso del primer turno.
            assert (await asyncio.wait_for(waiting, 10)).reached is True
        finally:
            if waiting is not None and not waiting.done():
                waiting.cancel()
                with contextlib.suppress(BaseException):
                    await waiting
            await second.rollback()
            async with maker() as cleanup:
                await cleanup.execute(delete(User).where(User.id == user.id))
                await cleanup.commit()


# ---------- integración: caché, costo y tope en plata ----------

_SONNET = "claude-sonnet-5-5"


def _cached(model: str, prompt: int, completion: int, read: int, write: int) -> UsageTally:
    tally = UsageTally()
    tally.add_result(
        CompletionResult(
            text="",
            finish_reason="stop",
            prompt_tokens=prompt,
            completion_tokens=completion,
            model_name=model,
            latency_ms=0.0,
            cache_read_tokens=read,
            cache_creation_tokens=write,
        )
    )
    return tally


@pytest.mark.integration
async def test_record_sums_the_cache_split_and_the_cost(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    store = LlmUsageStore(db_session)
    day = date(2026, 12, 10)

    await store.record(user_id=user.id, day=day, tally=_cached(_SONNET, 3400, 500, 2000, 400))
    await store.record(user_id=user.id, day=day, tally=_cached(_SONNET, 3400, 500, 2000, 400))
    await store.record(user_id=user.id, day=day, tally=_cached("org/a", 100, 10, 50, 0))

    rows = {
        row.model: row
        for row in await db_session.scalars(
            select(LlmUsageDaily).where(LlmUsageDaily.user_id == user.id)
        )
    }
    sonnet = rows[_SONNET]
    assert (sonnet.cache_read_tokens, sonnet.cache_write_tokens) == (4000, 800)
    assert sonnet.cost_micros == 2 * 8200
    # Un modelo sin precio guarda la caché pero no costo.
    assert (rows["org/a"].cache_read_tokens, rows["org/a"].cost_micros) == (50, 0)


@pytest.mark.integration
async def test_spend_splits_priced_cost_and_unpriced_tokens(db_session: AsyncSession) -> None:
    user = await _seed_user(db_session)
    store = LlmUsageStore(db_session)
    day = date(2026, 12, 10)
    await store.record(user_id=user.id, day=day, tally=_cached(_SONNET, 3400, 500, 2000, 400))
    await store.record(user_id=user.id, day=day, tally=_tally((_SONNET, 0, 0, False)))
    await store.record(user_id=user.id, day=day, tally=_tally(("org/a", 100, 10, True)))

    spend = await store.spend_on(user_id=user.id, day=day)

    # La llamada sin uso del modelo con precio se cobra como entrada sin caché.
    unknown = cost_micros(
        MODEL_PRICES[_SONNET], prompt_tokens=unknown_call_tokens(), completion_tokens=0
    )
    assert spend == DaySpend(cost_micros=8200 + unknown, unpriced_tokens=110)
    assert await store.spend_on(user_id=uuid.uuid4(), day=day) == DaySpend(0, 0)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("cost_limit_usd", "token_limit", "expected"),
    [
        (0.02, 1_000, False),  # 0,0082 USD y 110 tokens sin precio: abajo de los dos
        (0.008, 1_000, True),  # la plata alcanza el tope
        (0.02, 100, True),  # los tokens sin precio alcanzan su tope
        (None, 4_000, True),  # sin tope en plata, cuentan todos los tokens (3900 + 110)
        (None, 5_000, False),
    ],
)
async def test_over_daily_limit_with_the_cost_cap(
    db_session: AsyncSession, cost_limit_usd: float | None, token_limit: int, expected: bool
) -> None:
    user = await _seed_user(db_session)
    store = LlmUsageStore(db_session)
    day = usage_day(datetime.now(UTC))
    await store.record(user_id=user.id, day=day, tally=_cached(_SONNET, 3400, 500, 2000, 400))
    await store.record(user_id=user.id, day=day, tally=_tally(("org/a", 100, 10, True)))

    check = await over_daily_limit(
        db_session, user_id=user.id, limit=token_limit, cost_limit_usd=cost_limit_usd
    )

    assert check.reached is expected
