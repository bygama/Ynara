"""Uso del modelo por usuario y por día: registro, tope diario y vista del admin.

``LlmUsageStore`` es el único punto que escribe y lee ``llm_usage_daily``:

- ``record``: suma el ``UsageTally`` de un turno con un ``INSERT … ON CONFLICT DO
  UPDATE`` (atómico ante turnos concurrentes del mismo usuario, sin leer y reescribir).
  No commitea: va en la transacción del turno.
- ``tokens_on``: los tokens (entrada + salida) de un usuario en un día, para el tope.
- ``daily``: las filas de un rango de días, para ``GET /v1/admin/usage``.

El día es la fecha en ``APP_TIMEZONE`` (``usage_day``), fija para todos los usuarios.
El tope se chequea antes de llamar al modelo y el uso se suma al terminar el turno: dos
turnos concurrentes pueden pasar juntos el chequeo y superar el tope por un turno. El
rate-limit por minuto acota cuántos entran a la vez, pero es fail-open: con Redis caído
el exceso no tiene ese freno.

Para el tope, cada llamada con uso desconocido se cobra ``UNKNOWN_CALL_TOKENS``: sin
eso, un proveedor que no informa el uso dejaría el tope abierto. En la vista del admin
se muestran tal cual (``unknown_calls``), sin la estimación.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.prompts.datetime_context import APP_TIMEZONE
from app.llm.usage import UsageTally
from app.models.llm_usage import MODEL_NAME_MAX_LENGTH, LlmUsageDaily

_TZ = ZoneInfo(APP_TIMEZONE)

# Tokens que el tope le cobra a cada llamada que respondió sin informar el uso. Es una
# estimación conservadora de una llamada del chat: el contexto del alias conversacional
# (8192, ``ynara.config.json``) que el router llena con system, memoria e historial.
UNKNOWN_CALL_TOKENS = 8_192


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

        Entrada + salida informadas, más ``UNKNOWN_CALL_TOKENS`` por cada llamada con uso
        desconocido.
        """
        total = await self._session.scalar(
            select(
                func.coalesce(
                    func.sum(
                        LlmUsageDaily.prompt_tokens
                        + LlmUsageDaily.completion_tokens
                        + LlmUsageDaily.unknown_calls * UNKNOWN_CALL_TOKENS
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


async def over_daily_limit(
    session: AsyncSession, *, user_id: UUID, limit: int, now: datetime
) -> bool:
    """``True`` si el usuario ya gastó ``limit`` tokens o más en el día de ``now``."""
    used = await LlmUsageStore(session).tokens_on(user_id=user_id, day=usage_day(now))
    return used >= limit
