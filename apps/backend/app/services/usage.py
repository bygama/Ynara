"""Uso del modelo por usuario y por día: registro, tope diario y vista del admin.

``LlmUsageStore`` es el único punto que escribe y lee ``llm_usage_daily``:

- ``record``: suma el ``UsageTally`` de un turno con un ``INSERT … ON CONFLICT DO
  UPDATE`` (atómico ante turnos concurrentes del mismo usuario, sin leer y reescribir).
  No commitea: va en la transacción del turno.
- ``tokens_on``: los tokens (entrada + salida) de un usuario en un día, para el tope.
- ``spend_on``: lo mismo partido en plata (modelos con precio) y tokens (sin precio), para
  el tope en plata.
- ``daily``: las filas de un rango de días, para ``GET /v1/admin/usage`` y
  ``/v1/admin/people``, con el ``premium_until`` de cada usuario en la misma consulta.

El día es la fecha en ``APP_TIMEZONE`` (``usage_day``), fija para todos los usuarios.

El tope se chequea antes de llamar al modelo y el uso se suma al terminar el turno. Para
que dos turnos del mismo usuario no pasen juntos el chequeo, ``over_daily_limit`` toma
antes un lock consultivo de transacción por usuario (``lock_user_usage``) que dura hasta
el commit o el rollback de la request: los turnos del mismo usuario corren en serie y
cada uno ve el uso del anterior. La espera está acotada (``LOCK_WAIT_SECONDS``): si otro
turno del mismo usuario sigue en curso, levanta ``TurnInProgressError`` en vez de dejar
la request esperando con una conexión tomada. Lo que sí puede pasar es que el último
turno antes del tope lo supere, en lo que gaste ese turno.

Hay dos topes. Con ``CHAT_DAILY_COST_LIMIT_USD`` (el default), el tope es en plata: el
costo estimado del día (``cost_micros``, con el precio de cada clase de token, la caché
leída a una fracción de la entrada) contra ese monto. El uso de un modelo sin precio en
``app/llm/pricing.py`` (un proveedor compatible con OpenAI, los fakes) sigue contando en
tokens contra ``CHAT_DAILY_TOKEN_LIMIT``; alcanza cualquiera de los dos. Sin el tope en
plata, todo cuenta en tokens, como antes.

Para el tope, cada llamada con uso desconocido se cobra ``unknown_call_tokens()``, el
contexto más grande entre los alias de ``ynara.config.json``: sin eso, un proveedor que
no informa el uso dejaría el tope abierto (en plata, a precio de entrada sin caché). En la
vista del admin esa misma estimación (``unknown_calls_cost_micros``) va aparte del costo
guardado, no sumada: es una cota conservadora, no una medición (``usage_cost``).

``record_usage`` es la forma de sumar desde cualquier llamador (el turno, el clasificador,
la consolidación, la pasada del agente): en un savepoint propio y sin romper al que llama.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import APP_TIMEZONE
from app.llm.config import load_llm_config
from app.llm.pricing import MICROS_PER_USD, cost_micros, price_for
from app.llm.usage import UsageTally
from app.models.llm_usage import MODEL_NAME_MAX_LENGTH, LlmUsageDaily
from app.models.user import User

logger = logging.getLogger(__name__)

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


def month_start(day: date) -> date:
    """El primer día del mes calendario de ``day`` (una fecha de ``usage_day``)."""
    return day.replace(day=1)


def seconds_until_next_day(now: datetime) -> int:
    """Segundos hasta la medianoche siguiente en ``APP_TIMEZONE`` (al menos 1)."""
    local = now.astimezone(_TZ)
    midnight = datetime.combine(local.date() + timedelta(days=1), time.min, tzinfo=_TZ)
    return max(int((midnight - local).total_seconds()), 1)


@dataclass(frozen=True)
class DaySpend:
    """El uso de un día para el tope en plata: micro-USD de los modelos con precio y
    tokens de los que no tienen."""

    cost_micros: int
    unpriced_tokens: int


@dataclass(frozen=True)
class DailyUsageRow:
    """Una fila de ``llm_usage_daily`` sin el ORM (lo que ve el admin).

    ``premium_until`` es el de la cuenta hoy, no el que tenía en ``day``.
    """

    day: date
    user_id: UUID
    model: str
    prompt_tokens: int
    completion_tokens: int
    calls: int
    unknown_calls: int
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_micros: int = 0
    premium_until: datetime | None = None


@dataclass(frozen=True)
class UsageCost:
    """El costo de una fila, con lo que le falta a la vista.

    - ``cost_micros``: el guardado al sumar el uso.
    - ``estimated_calls`` / ``estimated_cost_micros``: las llamadas con uso desconocido de
      un modelo con precio y su costo con el criterio del tope. No están en ``cost_micros``.
    - ``uncosted_calls``: las llamadas sin costo guardado ni estimación.
    """

    priced: bool
    cost_micros: int
    estimated_calls: int
    estimated_cost_micros: int
    uncosted_calls: int


def unknown_calls_cost_micros(model: str, *, calls: int, tokens_per_call: int) -> int | None:
    """Lo que se le cobra a ``calls`` llamadas con uso desconocido de ``model``.

    Cada una, ``tokens_per_call`` (``unknown_call_tokens()``) tokens de entrada sin caché.
    ``None`` si el modelo no tiene precio.
    """
    price = price_for(model)
    if price is None:
        return None
    return cost_micros(price, prompt_tokens=calls * tokens_per_call, completion_tokens=0)


def usage_cost(row: DailyUsageRow, *, tokens_per_unknown_call: int) -> UsageCost:
    """El costo de ``row`` separando lo guardado, lo estimado y lo que no se sabe.

    Con precio, cualquier uso con tokens cuesta al menos 1 micro-USD (se redondea para
    arriba): tokens con costo 0 es una fila anterior a que se guardara el costo (la
    migración no lo calculó para atrás) o a que el modelo tuviera precio, no un uso gratis.
    """
    estimated = unknown_calls_cost_micros(
        row.model, calls=row.unknown_calls, tokens_per_call=tokens_per_unknown_call
    )
    if estimated is None:
        return UsageCost(
            priced=False,
            cost_micros=row.cost_micros,
            estimated_calls=0,
            estimated_cost_micros=0,
            uncosted_calls=row.calls if row.cost_micros == 0 else row.unknown_calls,
        )
    not_saved = row.cost_micros == 0 and row.prompt_tokens + row.completion_tokens > 0
    return UsageCost(
        priced=True,
        cost_micros=row.cost_micros,
        estimated_calls=row.unknown_calls,
        estimated_cost_micros=estimated,
        uncosted_calls=row.calls - row.unknown_calls if not_saved else 0,
    )


def tally_cost_micros(
    model: str,
    *,
    prompt_tokens: int,
    completion_tokens: int,
    cache_read_tokens: int,
    cache_write_tokens: int,
) -> int:
    """El costo estimado de un uso de ``model``; 0 si el modelo no tiene precio."""
    price = price_for(model)
    if price is None:
        return 0
    return cost_micros(
        price,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
    )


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
                cache_read_tokens=usage.cache_read_tokens,
                cache_write_tokens=usage.cache_write_tokens,
                cost_micros=tally_cost_micros(
                    model,
                    prompt_tokens=usage.prompt_tokens,
                    completion_tokens=usage.completion_tokens,
                    cache_read_tokens=usage.cache_read_tokens,
                    cache_write_tokens=usage.cache_write_tokens,
                ),
            )
            table = LlmUsageDaily.__table__.c
            stmt = stmt.on_conflict_do_update(
                index_elements=[table.user_id, table.day, table.model],
                set_={
                    "prompt_tokens": table.prompt_tokens + stmt.excluded.prompt_tokens,
                    "completion_tokens": table.completion_tokens + stmt.excluded.completion_tokens,
                    "calls": table.calls + stmt.excluded.calls,
                    "unknown_calls": table.unknown_calls + stmt.excluded.unknown_calls,
                    "cache_read_tokens": table.cache_read_tokens + stmt.excluded.cache_read_tokens,
                    "cache_write_tokens": table.cache_write_tokens
                    + stmt.excluded.cache_write_tokens,
                    "cost_micros": table.cost_micros + stmt.excluded.cost_micros,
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

    async def spend_on(self, *, user_id: UUID, day: date) -> DaySpend:
        """El uso del usuario en ``day`` para el tope en plata, modelo por modelo.

        Un modelo con precio suma su ``cost_micros`` y cada llamada con uso desconocido a
        ``unknown_call_tokens()`` tokens de entrada; uno sin precio suma sus tokens (con
        la misma estimación de las desconocidas). Son pocas filas por día (una por modelo).
        """
        rows = await self._session.scalars(
            select(LlmUsageDaily).where(LlmUsageDaily.user_id == user_id, LlmUsageDaily.day == day)
        )
        cost = 0
        unpriced = 0
        unknown_tokens = unknown_call_tokens()
        for row in rows:
            unknown_cost = unknown_calls_cost_micros(
                row.model, calls=row.unknown_calls, tokens_per_call=unknown_tokens
            )
            if unknown_cost is None:
                unpriced += (
                    row.prompt_tokens + row.completion_tokens + row.unknown_calls * unknown_tokens
                )
            else:
                cost += row.cost_micros + unknown_cost
        return DaySpend(cost_micros=cost, unpriced_tokens=unpriced)

    async def daily(
        self, *, since: date, user_ids: Sequence[UUID] | None = None
    ) -> list[DailyUsageRow]:
        """Las filas desde ``since`` (inclusive), del día más nuevo al más viejo.

        El ``premium_until`` sale del mismo ``SELECT`` (join por la FK): una sola consulta
        sin importar cuántos usuarios haya. De ``users`` no se lee nada más. ``user_ids``
        limita a esas cuentas; ``None`` trae todas.
        """
        filters = [LlmUsageDaily.day >= since]
        if user_ids is not None:
            filters.append(LlmUsageDaily.user_id.in_(user_ids))
        rows = await self._session.execute(
            select(LlmUsageDaily, User.premium_until)
            .join(User, User.id == LlmUsageDaily.user_id)
            .where(*filters)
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
                cache_read_tokens=row.cache_read_tokens,
                cache_write_tokens=row.cache_write_tokens,
                cost_micros=row.cost_micros,
                premium_until=premium_until,
            )
            for row, premium_until in rows
        ]


async def record_usage(
    session: AsyncSession, *, user_id: UUID, tally: UsageTally, day: date
) -> None:
    """Suma ``tally`` al día en un savepoint propio; si falla, el que llama sigue.

    El modelo ya respondió (y se pagó): un error de la base al sumar el uso (un timeout
    esperando la fila de otro turno, un deadlock) no puede costar la respuesta ni el
    trabajo del que llama. Sin el savepoint, en Postgres la sentencia fallida abortaría
    toda la transacción. El log lleva solo el tipo de la excepción (regla #4).
    """
    if not tally.by_model():
        return
    try:
        async with session.begin_nested():
            await LlmUsageStore(session).record(user_id=user_id, day=day, tally=tally)
    except Exception as exc:
        logger.warning("usage record failed: %s", type(exc).__name__)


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
    session: AsyncSession,
    *,
    user_id: UUID,
    limit: int,
    cost_limit_usd: float | None = None,
    wait_seconds: float = LOCK_WAIT_SECONDS,
) -> DailyLimitCheck:
    """Si el usuario ya alcanzó su tope de hoy, y el instante de la medición.

    Con ``cost_limit_usd``, el tope es en plata, más ``limit`` tokens para los modelos sin
    precio (alcanza cualquiera); sin él, ``limit`` tokens de todos los modelos.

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
    store = LlmUsageStore(session)
    day = usage_day(now)
    if cost_limit_usd is None:
        used = await store.tokens_on(user_id=user_id, day=day)
        return DailyLimitCheck(reached=used >= limit, now=now)
    spend = await store.spend_on(user_id=user_id, day=day)
    reached = spend.cost_micros >= cost_limit_usd * MICROS_PER_USD or spend.unpriced_tokens >= limit
    return DailyLimitCheck(reached=reached, now=now)
