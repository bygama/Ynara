"""Rangos y días del panel admin, en ``APP_TIMEZONE`` (el mismo día que ``usage_day``).

Lo comparten ``admin_metrics`` y ``admin_people``. Sin DB: arma fechas y expresiones SQL.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, Date, cast, func, literal_column
from sqlalchemy.orm import InstrumentedAttribute

from app.core.constants import APP_TIMEZONE
from app.services.usage import usage_day

_TZ = ZoneInfo(APP_TIMEZONE)

# Días de cada rango. ``24h`` es rodante; el resto son días de calendario contando hoy.
_RANGE_DAYS: dict[str, int] = {"24h": 1, "7d": 7, "30d": 30, "90d": 90}

# La zona va escrita en el SQL y no como parámetro. SQLAlchemy numera los parámetros de
# asyncpg por objeto: la MISMA expresión en el SELECT y el GROUP BY repite ``$1``, pero dos
# llamadas a ``local_day`` darían ``$1`` y ``$2``, y Postgres rechaza la consulta porque no
# sabe que valen lo mismo. Escrita en el SQL, da igual cuántas veces se arme.
_TZ_SQL = literal_column(f"'{APP_TIMEZONE}'")


@dataclass(frozen=True)
class RangeWindow:
    """El período pedido, ``[start, now)``, y el anterior, ``[prev_start, prev_end)``.

    El anterior son los mismos N días corridos para atrás: hoy va por la mitad, así que se
    compara contra un período que también termina a esta hora.
    """

    start: datetime
    now: datetime
    prev_start: datetime
    prev_end: datetime


def range_window(range_id: str, now: datetime | None = None) -> RangeWindow:
    """La ventana de ``range_id``: 24 horas rodantes, o los últimos N días contando hoy."""
    now = now or datetime.now(UTC)
    days = timedelta(days=_RANGE_DAYS[range_id])
    start = now - days if range_id == "24h" else start_of_last_days(_RANGE_DAYS[range_id], now)
    return RangeWindow(start=start, now=now, prev_start=start - days, prev_end=now - days)


def start_of_last_days(days: int, now: datetime) -> datetime:
    """La medianoche local con la que empiezan los últimos ``days`` días, contando hoy."""
    first = usage_day(now) - timedelta(days=days - 1)
    return datetime.combine(first, time.min, tzinfo=_TZ)


def local_dates(start: datetime, now: datetime) -> list[date]:
    """Las fechas locales de ``start`` a ``now``, las dos inclusive."""
    first, last = usage_day(start), usage_day(now)
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


def local_day(column: InstrumentedAttribute[datetime]) -> ColumnElement[date]:
    """La fecha local de un ``timestamptz``, para agrupar o contar por día."""
    return cast(func.timezone(_TZ_SQL, column), Date)
