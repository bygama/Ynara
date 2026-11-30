"""Tests de ``app/core/voice_quota.py``: las cuotas diarias de voz (ADR-029).

Sin Redis: el ``InMemoryTokenStore`` hace de store y el ``now`` va fijo, así el corte
del día (medianoche de Buenos Aires, no de UTC) se prueba sin depender del reloj.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from app.core.token_store import InMemoryTokenStore
from app.core.voice_quota import (
    STT_ESTIMATED_BYTES_PER_SECOND,
    charge_speech_chars,
    charge_stt_seconds,
    estimate_audio_seconds,
    seconds_until_local_midnight,
    speech_chars_used,
    stt_seconds_used,
)

# 23:30 del 30/11 en Buenos Aires (UTC-3) = 02:30 UTC del 1/12: en UTC ya es otro día.
_LATE_NIGHT = datetime(2026, 12, 1, 2, 30, tzinfo=UTC)
# 00:30 del 1/12 en Buenos Aires: el día local siguiente.
_AFTER_MIDNIGHT = datetime(2026, 12, 1, 3, 30, tzinfo=UTC)


def test_seconds_until_local_midnight_uses_buenos_aires() -> None:
    assert seconds_until_local_midnight(_LATE_NIGHT) == 30 * 60
    assert seconds_until_local_midnight(datetime(2026, 12, 1, 2, 59, 59, tzinfo=UTC)) == 1


def test_seconds_until_local_midnight_is_never_zero() -> None:
    # Justo a la medianoche local: falta un día entero, nunca 0.
    assert seconds_until_local_midnight(datetime(2026, 12, 1, 3, 0, tzinfo=UTC)) == 86400


def test_the_estimate_assumes_16_kbps() -> None:
    assert STT_ESTIMATED_BYTES_PER_SECOND == 16_000 // 8
    assert estimate_audio_seconds(32_000) == 16.0


async def test_stt_seconds_accumulate_rounded_up() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 0
    await charge_stt_seconds(store, user_id=user, seconds=2.1, now=_LATE_NIGHT)
    await charge_stt_seconds(store, user_id=user, seconds=0.2, now=_LATE_NIGHT)

    # 2,1 -> 3 y 0,2 -> 1 (mínimo un segundo por llamada).
    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 4


async def test_reading_does_not_charge() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    for _ in range(3):
        await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT)
        await speech_chars_used(store, user_id=user, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 0
    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 0


async def test_the_day_turns_at_local_midnight_not_utc() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    await charge_stt_seconds(store, user_id=user, seconds=10, now=_LATE_NIGHT)
    await charge_speech_chars(store, user_id=user, chars=50, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_AFTER_MIDNIGHT) == 0
    assert await speech_chars_used(store, user_id=user, now=_AFTER_MIDNIGHT) == 0
    # El mismo día local sigue contando, aunque en UTC ya haya cambiado la fecha.
    same_local_day = datetime(2026, 11, 30, 20, 0, tzinfo=UTC)
    assert await stt_seconds_used(store, user_id=user, now=same_local_day) == 10


async def test_stt_and_tts_and_users_are_separate_buckets() -> None:
    store = InMemoryTokenStore()
    user, other = str(uuid.uuid4()), str(uuid.uuid4())

    await charge_stt_seconds(store, user_id=user, seconds=5, now=_LATE_NIGHT)
    await charge_speech_chars(store, user_id=user, chars=7, now=_LATE_NIGHT)

    assert await stt_seconds_used(store, user_id=user, now=_LATE_NIGHT) == 5
    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 7
    assert await stt_seconds_used(store, user_id=other, now=_LATE_NIGHT) == 0
    assert await speech_chars_used(store, user_id=other, now=_LATE_NIGHT) == 0


async def test_charging_zero_chars_is_a_no_op() -> None:
    store = InMemoryTokenStore()
    user = str(uuid.uuid4())

    await charge_speech_chars(store, user_id=user, chars=0, now=_LATE_NIGHT)

    assert await speech_chars_used(store, user_id=user, now=_LATE_NIGHT) == 0
