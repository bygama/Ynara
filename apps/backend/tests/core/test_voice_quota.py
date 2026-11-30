"""Tests de ``app/core/voice_quota.py``: las cuotas diarias de voz (ADR-029).

Sin Redis: el ``InMemoryTokenStore`` hace de store y el ``now`` va fijo, así el corte
del día (medianoche de Buenos Aires, no de UTC) se prueba sin depender del reloj.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

from app.core.token_store import InMemoryTokenStore
from app.core.voice_quota import (
    STT_ESTIMATED_BYTES_PER_SECOND,
    estimate_audio_seconds,
    release,
    reserve_speech_chars,
    reserve_stt_seconds,
    seconds_until_local_midnight,
    settle_stt_seconds,
    speech_chars_used,
    stt_seconds_used,
)

# 23:30 del 30/11 en Buenos Aires (UTC-3) = 02:30 UTC del 1/12: en UTC ya es otro día.
_LATE_NIGHT = datetime(2026, 12, 1, 2, 30, tzinfo=UTC)
# 00:30 del 1/12 en Buenos Aires: el día local siguiente.
_AFTER_MIDNIGHT = datetime(2026, 12, 1, 3, 30, tzinfo=UTC)


class _YieldingStore(InMemoryTokenStore):
    """Store que cede el loop en cada operación, como un Redis de verdad: así las
    reservas en paralelo se intercalan de verdad entre el INCRBY y la devolución."""

    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        await asyncio.sleep(0)
        total = await super().incr_with_ttl(key, ttl_seconds=ttl_seconds, amount=amount)
        await asyncio.sleep(0)
        return total


def test_seconds_until_local_midnight_uses_buenos_aires() -> None:
    assert seconds_until_local_midnight(_LATE_NIGHT) == 30 * 60
    assert seconds_until_local_midnight(datetime(2026, 12, 1, 2, 59, 59, tzinfo=UTC)) == 1


def test_seconds_until_local_midnight_is_never_zero() -> None:
    # Justo a la medianoche local: falta un día entero, nunca 0.
    assert seconds_until_local_midnight(datetime(2026, 12, 1, 3, 0, tzinfo=UTC)) == 86400


def test_the_estimate_assumes_16_kbps() -> None:
    assert STT_ESTIMATED_BYTES_PER_SECOND == 16_000 // 8
    assert estimate_audio_seconds(32_000) == 16.0


async def test_stt_reserves_the_size_estimate_rounded_up() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    first = await reserve_stt_seconds(
        store, user_id=user, size_bytes=4_200, limit=100, now=_LATE_NIGHT
    )
    second = await reserve_stt_seconds(
        store, user_id=user, size_bytes=1, limit=100, now=_LATE_NIGHT
    )

    # 2,1 -> 3 y 0,0005 -> 1 (mínimo un segundo por pedido).
    assert first is not None
    assert first.amount == 3
    assert second is not None
    assert second.amount == 1
    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 4


async def test_a_reservation_that_does_not_fit_is_given_back() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    fits = await reserve_speech_chars(store, user_id=user, chars=60, limit=100, now=_LATE_NIGHT)
    over = await reserve_speech_chars(store, user_id=user, chars=41, limit=100, now=_LATE_NIGHT)
    exact = await reserve_speech_chars(store, user_id=user, chars=40, limit=100, now=_LATE_NIGHT)

    assert fits is not None
    assert over is None
    assert exact is not None
    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 100


async def test_parallel_reservations_cannot_exceed_the_limit() -> None:
    """30 pedidos en paralelo de 1700 s contra un tope de 1800: entra uno solo."""
    store = _YieldingStore()
    user = str(uuid.uuid4())
    size = 1700 * STT_ESTIMATED_BYTES_PER_SECOND

    results = await asyncio.gather(
        *(
            reserve_stt_seconds(store, user_id=user, size_bytes=size, limit=1800, now=_LATE_NIGHT)
            for _ in range(30)
        )
    )

    granted = [r for r in results if r is not None]
    assert len(granted) == 1
    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 1700


async def test_parallel_speech_reservations_never_pass_the_limit() -> None:
    store = _YieldingStore()
    user = str(uuid.uuid4())

    results = await asyncio.gather(
        *(
            reserve_speech_chars(store, user_id=user, chars=300, limit=1000, now=_LATE_NIGHT)
            for _ in range(20)
        )
    )

    granted = sum(r is not None for r in results)
    used = await speech_chars_used(store, user_id=user, now=_LATE_NIGHT)
    assert used == 300 * granted
    assert used <= 1000
    assert granted >= 1


async def test_release_gives_the_whole_reservation_back() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    reservation = await reserve_speech_chars(
        store, user_id=user, chars=70, limit=100, now=_LATE_NIGHT
    )
    assert reservation is not None
    await release(store, reservation)

    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 0


async def test_settle_adjusts_to_the_real_seconds_both_ways() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())
    size = 10 * STT_ESTIMATED_BYTES_PER_SECOND  # 10 s estimados

    up = await reserve_stt_seconds(store, user_id=user, size_bytes=size, limit=100, now=_LATE_NIGHT)
    assert up is not None
    await settle_stt_seconds(store, up, audio_seconds=24.2)  # +15 (24,2 -> 25)
    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 25

    down = await reserve_stt_seconds(
        store, user_id=user, size_bytes=size, limit=100, now=_LATE_NIGHT
    )
    assert down is not None
    await settle_stt_seconds(store, down, audio_seconds=3.0)  # -7
    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 28


async def test_adjustments_never_leave_the_counter_below_zero() -> None:
    """Si la key se perdió entre la reserva y el ajuste (Redis reiniciado), queda en 0."""
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())
    reservation = await reserve_speech_chars(
        store, user_id=user, chars=50, limit=100, now=_LATE_NIGHT
    )
    assert reservation is not None
    await store.delete(reservation.key)

    await release(store, reservation)

    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 0


async def test_the_day_turns_at_local_midnight_not_utc() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    await reserve_stt_seconds(store, user_id=user, size_bytes=20_000, limit=100, now=_LATE_NIGHT)
    await reserve_speech_chars(store, user_id=user, chars=50, limit=100, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_AFTER_MIDNIGHT) == 0
    assert await speech_chars_used(store, user_id=user, now=_AFTER_MIDNIGHT) == 0
    # El mismo día local sigue contando, aunque en UTC ya haya cambiado la fecha.
    same_local_day = datetime(2026, 11, 30, 20, 0, tzinfo=UTC)
    assert await stt_seconds_used(store, user_id=user, now=same_local_day) == 10


async def test_a_settle_after_midnight_goes_to_the_day_of_the_reservation() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())
    reservation = await reserve_stt_seconds(
        store, user_id=user, size_bytes=20_000, limit=100, now=_LATE_NIGHT
    )
    assert reservation is not None

    await settle_stt_seconds(store, reservation, audio_seconds=12)

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 12
    assert await stt_seconds_used(store, user_id=user, now=_AFTER_MIDNIGHT) == 0


async def test_stt_and_tts_and_users_are_separate_buckets() -> None:
    store = InMemoryTokenStore()
    user, other = str(uuid.uuid4()), str(uuid.uuid4())

    await reserve_stt_seconds(store, user_id=user, size_bytes=10_000, limit=100, now=_LATE_NIGHT)
    await reserve_speech_chars(store, user_id=user, chars=7, limit=100, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 5
    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 7
    assert await stt_seconds_used(store, user_id=other, now=_LATE_NIGHT) == 0
    assert await speech_chars_used(store, user_id=other, now=_LATE_NIGHT) == 0


async def test_reading_does_not_reserve() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    for _ in range(3):
        await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT)
        await speech_chars_used(store, user_id=user, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 0
    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 0
