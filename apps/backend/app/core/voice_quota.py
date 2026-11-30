"""Cuotas DIARIAS de voz por usuario (ADR-029): segundos de audio y caracteres hablados.

El rate-limit (``ratelimit.py``) frena ráfagas por minuto; esto acota el consumo del
día: el STT cobra por minuto de audio y el TTS por carácter, así que un usuario que
respeta el rate-limit todo el día igual tiene un tope.

- STT: ``VOICE_DAILY_AUDIO_SECONDS`` segundos de audio transcripto por día.
- TTS: ``VOICE_DAILY_SPEECH_CHARS`` caracteres sintetizados por día.

El día se corta a la medianoche de ``America/Argentina/Buenos_Aires``, el huso de la
app (``APP_TIMEZONE`` de ``app/llm/prompts/datetime_context.py`` y el ``timezone`` de
Celery). Se repite acá porque ``app.core`` no importa ``app.llm`` (ADR-011).

Los contadores viven en Redis vía el ``TokenStore`` (``incr_with_ttl``), con la fecha
local en la key (``voice:quota:stt:{user_id}:{YYYY-MM-DD}``) y un TTL de dos días: la
key del día anterior se va sola. El ``user_id`` es un UUID opaco y va crudo, como en el
rate-limit.

**Reserva antes de llamar al proveedor.** Cada pedido suma lo que va a consumir con un
INCRBY atómico (``reserve_*``) ANTES de la llamada; si el total nuevo pasa el tope, lo
devuelve y el endpoint responde 429. Como el INCRBY es atómico, pedidos en paralelo no
pueden pasar el tope entre todos: el que no entra devuelve su parte y no llama. La
reserva se queda aunque la llamada falle o venza el plazo (el proveedor puede cobrarla
igual); solo se devuelve (``release``) si el proveedor no llegó a llamarse. Si después
el proveedor informa los segundos reales, ``settle_stt_seconds`` ajusta la diferencia.

Qué acota exactamente:

- TTS: los caracteres pedidos, exactos.
- STT: los segundos ESTIMADOS por tamaño a 16 kbit/s (``estimate_audio_seconds``),
  salvo que el proveedor informe la duración real (los ``gpt-4o-*-transcribe`` cobran
  por tokens y no la informan). La estimación depende del bitrate con que grabó el
  cliente: con audio a 24-32 kbit/s cuenta de más; con audio de bitrate más bajo
  (8 kbit/s) los segundos reales pueden ser hasta ~2x lo estimado.
- Fail-open como el rate-limit: si Redis cae, ``incr_with_ttl`` devuelve 0, la reserva
  pasa y la voz sigue andando SIN tope hasta que Redis vuelve.

Las funciones reciben el tope y el ``now`` por parámetro (no leen la config): así el
router decide y los tests fijan.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.token_store import TokenStore

__all__ = [
    "STT_ESTIMATED_BYTES_PER_SECOND",
    "VOICE_QUOTA_TIMEZONE",
    "QuotaReservation",
    "estimate_audio_seconds",
    "release",
    "reserve_speech_chars",
    "reserve_stt_seconds",
    "seconds_until_local_midnight",
    "settle_stt_seconds",
    "speech_chars_used",
    "stt_seconds_used",
]

# El huso de la app (ver docstring del módulo).
VOICE_QUOTA_TIMEZONE = ZoneInfo("America/Argentina/Buenos_Aires")

# Estimación de la duración por tamaño cuando el proveedor no la informa: se asume audio
# a 16 kbit/s (= 2000 bytes por segundo). Un Opus de voz de un navegador o un celular
# suele ir a 24-32 kbit/s y ahí la estimación da MÁS segundos de los reales; con un
# bitrate más bajo (8 kbit/s) da hasta ~la mitad de los reales.
STT_ESTIMATED_BYTES_PER_SECOND = 2000

_STT_QUOTA_PREFIX = "voice:quota:stt:"
_TTS_QUOTA_PREFIX = "voice:quota:tts:"
# Dos días: cubre el día entero aunque la key nazca a las 00:00 y deja margen. La fecha
# va en la key, así que el TTL solo limpia; no define la ventana.
_QUOTA_TTL_SECONDS = 2 * 24 * 60 * 60


@dataclass(frozen=True)
class QuotaReservation:
    """Lo reservado por un pedido: la key del día en que se reservó y cuánto.

    Guarda la key (no el día): el ajuste o la devolución van al mismo contador aunque
    el pedido cruce la medianoche.
    """

    key: str
    amount: int


def _local_now(now: datetime | None) -> datetime:
    """``now`` (o el instante actual) en el huso de la app."""
    return (now or datetime.now(UTC)).astimezone(VOICE_QUOTA_TIMEZONE)


def _local_day(now: datetime | None) -> date:
    return _local_now(now).date()


def _stt_key(user_id: str, now: datetime | None) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_STT_QUOTA_PREFIX}{user_id}:{_local_day(now).isoformat()}"


def _tts_key(user_id: str, now: datetime | None) -> str:
    # user_id es un UUID opaco (no PII directa): va crudo, no hasheado.
    return f"{_TTS_QUOTA_PREFIX}{user_id}:{_local_day(now).isoformat()}"


def _billable_seconds(seconds: float) -> int:
    """Segundos para la cuota: redondeados para arriba, mínimo 1 por pedido."""
    return max(1, math.ceil(seconds))


def seconds_until_local_midnight(now: datetime | None = None) -> int:
    """Segundos (redondeados para arriba, mínimo 1) hasta la próxima medianoche local.

    Es el ``Retry-After`` del 429 por cuota: a esa hora arranca el contador del día.
    """
    local = _local_now(now)
    midnight = datetime.combine(
        local.date() + timedelta(days=1), datetime.min.time(), tzinfo=VOICE_QUOTA_TIMEZONE
    )
    return max(1, math.ceil((midnight - local).total_seconds()))


def estimate_audio_seconds(size_bytes: int) -> float:
    """Duración estimada de ``size_bytes`` de audio a 16 kbit/s (ver la constante)."""
    return size_bytes / STT_ESTIMATED_BYTES_PER_SECOND


async def _add(store: TokenStore, key: str, amount: int) -> int:
    """Suma ``amount`` (puede ser negativo) al contador, sin dejarlo por debajo de 0.

    Un negativo solo puede quedar si la key se perdió entre la reserva y el ajuste
    (Redis reiniciado): en ese caso se lleva de vuelta a 0.
    """
    total = await store.incr_with_ttl(key, ttl_seconds=_QUOTA_TTL_SECONDS, amount=amount)
    if total < 0:
        await store.incr_with_ttl(key, ttl_seconds=_QUOTA_TTL_SECONDS, amount=-total)
        return 0
    return total


async def _reserve(
    store: TokenStore, key: str, *, amount: int, limit: int
) -> QuotaReservation | None:
    """Reserva ``amount`` con un INCRBY atómico; ``None`` (y devuelve) si pasa ``limit``."""
    total = await _add(store, key, amount)
    if total > limit:
        await _add(store, key, -amount)
        return None
    return QuotaReservation(key=key, amount=amount)


async def reserve_stt_seconds(
    store: TokenStore, *, user_id: str, size_bytes: int, limit: int, now: datetime | None = None
) -> QuotaReservation | None:
    """Reserva los segundos estimados de ``size_bytes`` de audio; ``None`` si no entran."""
    amount = _billable_seconds(estimate_audio_seconds(size_bytes))
    return await _reserve(store, _stt_key(user_id, now), amount=amount, limit=limit)


async def reserve_speech_chars(
    store: TokenStore, *, user_id: str, chars: int, limit: int, now: datetime | None = None
) -> QuotaReservation | None:
    """Reserva ``chars`` caracteres de síntesis; ``None`` si no entran."""
    return await _reserve(store, _tts_key(user_id, now), amount=max(0, chars), limit=limit)


async def settle_stt_seconds(
    store: TokenStore, reservation: QuotaReservation, *, audio_seconds: float
) -> None:
    """Ajusta la reserva a los segundos que informó el proveedor (más o menos)."""
    delta = _billable_seconds(audio_seconds) - reservation.amount
    if delta:
        await _add(store, reservation.key, delta)


async def release(store: TokenStore, reservation: QuotaReservation) -> None:
    """Devuelve la reserva entera: solo si el proveedor no llegó a llamarse."""
    if reservation.amount:
        await _add(store, reservation.key, -reservation.amount)


async def stt_seconds_used(store: TokenStore, *, user_id: str, now: datetime | None = None) -> int:
    """Segundos de audio reservados hoy por ``user_id`` (0 si Redis cae)."""
    # ``amount=0`` es una lectura: INCRBY 0 no cambia el valor y, si la key no existe,
    # la crea en 0 con su TTL (no queda huérfana).
    return await store.incr_with_ttl(
        _stt_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=0
    )


async def speech_chars_used(store: TokenStore, *, user_id: str, now: datetime | None = None) -> int:
    """Caracteres reservados hoy por ``user_id`` (0 si Redis cae)."""
    # ``amount=0`` es una lectura (ver ``stt_seconds_used``).
    return await store.incr_with_ttl(
        _tts_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=0
    )
