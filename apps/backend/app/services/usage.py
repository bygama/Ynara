"""Uso del modelo por usuario y por día: registro, tope diario y vista del admin.

``LlmUsageStore`` es el único punto que escribe y lee ``llm_usage_daily``:

- ``record``: suma el ``UsageTally`` de un turno con un ``INSERT … ON CONFLICT DO
  UPDATE`` (atómico ante turnos concurrentes del mismo usuario, sin leer y reescribir).
  No commitea: va en la transacción del turno.
- ``tokens_on``: los tokens (entrada + salida) de un usuario en un día, para el tope.
- ``daily``: las filas de un rango de días, para ``GET /v1/admin/usage``.

El día es la fecha en ``APP_TIMEZONE`` (``usage_day``), fija para todos los usuarios.

El tope se chequea antes de llamar al modelo y el uso se suma al terminar el turno. Para
que dos turnos del mismo usuario no pasen juntos el chequeo, ``over_daily_limit`` toma
antes un lock consultivo de transacción por usuario (``lock_user_usage``) que dura hasta
el commit o el rollback de la request: los turnos del mismo usuario corren en serie y
cada uno ve el uso del anterior. La espera está acotada (``LOCK_WAIT_SECONDS``): si otro
turno del mismo usuario sigue en curso, levanta ``TurnInProgressError`` en vez de dejar
la request esperando con una conexión tomada. Lo que sí puede pasar es que el último
turno antes del tope lo supere, en lo que gaste ese turno.

Para el tope, cada llamada con uso desconocido se cobra ``unknown_call_tokens()``, el
contexto más grande entre los alias de ``ynara.config.json``: sin eso, un proveedor que
no informa el uso dejaría el tope abierto. En la vista del admin se muestran tal cual
(``unknown_calls``), sin la estimación.
"""

from __future__ import annotations

import asyncio
import hashlib
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import APP_TIMEZONE
from app.llm.config import load_llm_config
from app.llm.usage import UsageTally
from app.models.llm_usage import MODEL_NAME_MAX_LENGTH, LlmUsageDaily

_TZ = ZoneInfo(APP_TIMEZONE)

# Cuánto espera un turno a que termine otro del mismo usuario antes de rendirse, y cada
# cuánto reintenta el lock. Acotado: la request espera con una conexión del pool tomada.
LOCK_WAIT_SECONDS = 5.0
_LOCK_POLL_SECONDS = 0.2

# Prefijo de la clave del lock consultivo: la separa de cualquier otro lock consultivo.
_LOCK_KEY_PREFIX = b"ynara:llm_usage:"


class TurnInProgressError(Exception):
    """Otro turno del mismo usuario tiene el lock del tope y no lo soltó a tiempo."""


@dataclass(frozen=True)
class DailyLimitCheck:
    """Resultado del chequeo del tope: si se alcanzó y el instante con el que se midió."""

    reached: bool
    now: datetime


def unknown_call_tokens() -> int:
    """Tokens que el tope le cobra a una llamada que respondió sin informar el uso.

    Es una estimación conservadora: el contexto más grande entre los alias de modelo
    (``context_tokens`` de ``ynara.config.json``), que el router llena con system,
    memoria e historial. No se sabe qué alias atendió la llamada, así que va el mayor.
    """
    return max(model.context_tokens for model in load_llm_config().models.values())


def usage_day(now: datetime) -> date:
    """La fecha de ``now`` (con huso) en ``APP_TIMEZONE``: el día al que se suma el uso."""
    return now.astimezone(_TZ).date()


def seconds_until_next_day(now: datetime) -> int:
    """Segundos hasta la medianoche siguiente en ``APP_TIMEZONE`` (al menos 1)."""
    local = now.astimezone(_TZ)
    midnight = datetime.combine(local.date() + timedelta(days=1), time.min, tzinfo=_TZ)
    return max(int((midnight - local).total_seconds()), 1)


@dataclass(frozen=True)
class DailyUsageRow:
    """Una fila de ``llm_usage_daily`` sin el ORM (lo que ve el admin)."""

    day: date
    user_id: UUID
    model: str
    prompt_tokens: int
    completion_tokens: int
    calls: int
    unknown_calls: int


class LlmUsageStore:
    """Lee y escribe ``llm_usage_daily`` sobre la sesión de la request."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def record(self, *, user_id: UUID, day: date, tally: UsageTally) -> None:
        """Suma el uso del turno a las filas ``(user_id, day, modelo)``; no commitea.

        Los modelos van en orden: dos turnos concurrentes del mismo usuario toman los
        locks de fila en el mismo orden y no se bloquean entre sí.
        """
        for model, usage in sorted(tally.by_model().items()):
            if usage.calls == 0:
                continue
            stmt = insert(LlmUsageDaily).values(
                user_id=user_id,
                day=day,
                model=model[:MODEL_NAME_MAX_LENGTH],
                prompt_tokens=usage.prompt_tokens,
                completion_tokens=usage.completion_tokens,
                calls=usage.calls,
                unknown_calls=usage.unknown_calls,
            )
            table = LlmUsageDaily.__table__.c
            stmt = stmt.on_conflict_do_update(
                index_elements=[table.user_id, table.day, table.model],
                set_={
                    "prompt_tokens": table.prompt_tokens + stmt.excluded.prompt_tokens,
                    "completion_tokens": table.completion_tokens + stmt.excluded.completion_tokens,
                    "calls": table.calls + stmt.excluded.calls,
                    "unknown_calls": table.unknown_calls + stmt.excluded.unknown_calls,
                    # ``onupdate`` no corre en un ON CONFLICT: se pone a mano.
                    "updated_at": func.now(),
                },
            )
            await self._session.execute(stmt)

    async def tokens_on(self, *, user_id: UUID, day: date) -> int:
        """Tokens del usuario en ``day`` que cuenta el tope, sumando todos los modelos.

        Entrada + salida informadas, más ``unknown_call_tokens()`` por cada llamada con
        uso desconocido.
        """
        total = await self._session.scalar(
            select(
                func.coalesce(
                    func.sum(
                        LlmUsageDaily.prompt_tokens
                        + LlmUsageDaily.completion_tokens
                        + LlmUsageDaily.unknown_calls * unknown_call_tokens()
                    ),
                    0,
                )
            ).where(LlmUsageDaily.user_id == user_id, LlmUsageDaily.day == day)
        )
        return int(total or 0)

    async def daily(self, *, since: date) -> list[DailyUsageRow]:
        """Las filas desde ``since`` (inclusive), del día más nuevo al más viejo."""
        rows = await self._session.scalars(
            select(LlmUsageDaily)
            .where(LlmUsageDaily.day >= since)
            .order_by(
                LlmUsageDaily.day.desc(),
                (LlmUsageDaily.prompt_tokens + LlmUsageDaily.completion_tokens).desc(),
                LlmUsageDaily.user_id,
                LlmUsageDaily.model,
            )
        )
        return [
            DailyUsageRow(
                day=row.day,
                user_id=row.user_id,
                model=row.model,
                prompt_tokens=row.prompt_tokens,
                completion_tokens=row.completion_tokens,
                calls=row.calls,
                unknown_calls=row.unknown_calls,
            )
            for row in rows
        ]


def _lock_key(user_id: UUID) -> int:
    """Clave ``bigint`` del lock de ``user_id``: hash del prefijo y los 16 bytes del UUID."""
    digest = hashlib.blake2b(_LOCK_KEY_PREFIX + user_id.bytes, digest_size=8).digest()
    return int.from_bytes(digest, "big", signed=True)


async def lock_user_usage(
    session: AsyncSession, *, user_id: UUID, wait_seconds: float = LOCK_WAIT_SECONDS
) -> bool:
    """Toma el lock consultivo del tope de ``user_id`` hasta el fin de la transacción.

    Si otro turno del mismo usuario lo tiene, reintenta hasta ``wait_seconds``: ese
    turno lo suelta con su commit (después de sumar su uso) o con el rollback de su
    request. Devuelve ``False`` si no lo consiguió a tiempo.
    """
    key = _lock_key(user_id)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait_seconds
    while True:
        if await session.scalar(select(func.pg_try_advisory_xact_lock(key))):
            return True
        if loop.time() >= deadline:
            return False
        await asyncio.sleep(_LOCK_POLL_SECONDS)


async def over_daily_limit(
    session: AsyncSession, *, user_id: UUID, limit: int, wait_seconds: float = LOCK_WAIT_SECONDS
) -> DailyLimitCheck:
    """Si el usuario ya gastó ``limit`` tokens o más hoy, y el instante de la medición.

    Antes de leer toma ``lock_user_usage``: el turno que sigue queda dueño del lock
    hasta su commit, así otro turno del mismo usuario no lee el uso viejo mientras tanto.
    El instante se toma después de conseguir el lock, para medir el día correcto aunque
    la espera cruce la medianoche.

    Raises:
        TurnInProgressError: otro turno del mismo usuario no soltó el lock a tiempo.
    """
    if not await lock_user_usage(session, user_id=user_id, wait_seconds=wait_seconds):
        raise TurnInProgressError
    now = datetime.now(UTC)
    used = await LlmUsageStore(session).tokens_on(user_id=user_id, day=usage_day(now))
    return DailyLimitCheck(reached=used >= limit, now=now)
