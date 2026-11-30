"""Cuotas DIARIAS de voz por usuario (ADR-029): segundos de audio y caracteres hablados.

El rate-limit (``ratelimit.py``) frena ráfagas por minuto; esto pone techo al gasto del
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
rate-limit. Fail-open como el rate-limit: si Redis cae, ``incr_with_ttl`` devuelve 0,
el uso se lee como 0 y la voz sigue andando (sin techo hasta que Redis vuelve).

Es una cuota "blanda": se lee el uso, se llama al proveedor y recién después se carga
lo consumido; dos pedidos en paralelo pueden pasar el tope por lo que dure uno. Alcanza
para cortar el gasto sostenido, que es lo que importa. Las funciones reciben el tope y
el ``now`` por parámetro (no leen la config): así el router decide y los tests fijan.
"""

from __future__ import annotations

import math
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.token_store import TokenStore

__all__ = [
    "STT_ESTIMATED_BYTES_PER_SECOND",
    "VOICE_QUOTA_TIMEZONE",
    "charge_speech_chars",
    "charge_stt_seconds",
    "estimate_audio_seconds",
    "seconds_until_local_midnight",
    "speech_chars_used",
    "stt_seconds_used",
]

# El huso de la app (ver docstring del módulo).
VOICE_QUOTA_TIMEZONE = ZoneInfo("America/Argentina/Buenos_Aires")

# Estimación CONSERVADORA de la duración cuando el proveedor no la informa: se asume
# audio a 16 kbit/s (= 2000 bytes por segundo). Un Opus de voz de un navegador o un
# celular suele ir a 24-32 kbit/s, así que con 16 kbit/s la estimación da MÁS segundos
# de los reales: si se equivoca, se equivoca a favor del tope y no del gasto.
STT_ESTIMATED_BYTES_PER_SECOND = 2000

_STT_QUOTA_PREFIX = "voice:quota:stt:"
_TTS_QUOTA_PREFIX = "voice:quota:tts:"
# Dos días: cubre el día entero aunque la key nazca a las 00:00 y deja margen. La fecha
# va en la key, así que el TTL solo limpia; no define la ventana.
_QUOTA_TTL_SECONDS = 2 * 24 * 60 * 60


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


async def stt_seconds_used(store: TokenStore, *, user_id: str, now: datetime | None = None) -> int:
    """Segundos de audio transcriptos hoy por ``user_id`` (0 si Redis cae)."""
    # ``amount=0`` es una lectura: INCRBY 0 no cambia el valor y, si la key no existe,
    # la crea en 0 con su TTL (no queda huérfana).
    return await store.incr_with_ttl(
        _stt_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=0
    )


async def charge_stt_seconds(
    store: TokenStore, *, user_id: str, seconds: float, now: datetime | None = None
) -> None:
    """Carga ``seconds`` (redondeado para arriba, mínimo 1) a la cuota de hoy."""
    amount = max(1, math.ceil(seconds))
    await store.incr_with_ttl(_stt_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=amount)


async def speech_chars_used(store: TokenStore, *, user_id: str, now: datetime | None = None) -> int:
    """Caracteres sintetizados hoy por ``user_id`` (0 si Redis cae)."""
    # ``amount=0`` es una lectura (ver ``stt_seconds_used``).
    return await store.incr_with_ttl(
        _tts_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=0
    )


async def charge_speech_chars(
    store: TokenStore, *, user_id: str, chars: int, now: datetime | None = None
) -> None:
    """Carga ``chars`` caracteres a la cuota de hoy (no-op si es 0 o menos)."""
    if chars <= 0:
        return
    await store.incr_with_ttl(_tts_key(user_id, now), ttl_seconds=_QUOTA_TTL_SECONDS, amount=chars)
