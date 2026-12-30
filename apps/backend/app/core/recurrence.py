"""Fechas que se repiten: reglas RFC 5545 evaluadas en la hora local de la persona.

Lo comparten los recordatorios que se repiten (una sola ``RRULE`` validada) y los avisos de
los eventos repetidos (las líneas de ``calendar_events.recurrence``, ADR-023). Se evalúa en
hora local, no en UTC: «todos los días a las 9» sigue siendo a las 9 si cambia el horario de
verano.

Las reglas las escribe el modelo o la persona, y las evalúa un worker que comparten todas las
cuentas. Por eso no se usa ``dateutil``: una regla que no cae nunca lo hace buscar hasta el año
9999. Acá se mira día por día si cae o no, desde la fecha pedida y hasta ``_HORIZON``: el costo
tiene techo con cualquier regla, y no hay más de una fecha por día. Lo que no está en
``_PARTS`` es un ``ValueError``. Los errores nunca llevan el valor recibido (regla #4).
"""

from __future__ import annotations

import re
from calendar import isleap, monthrange
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from zoneinfo import ZoneInfo

from app.core.timezones import tz_or_app

__all__ = [
    "EVENT_RECURRENCE_MAX_CHARS",
    "MAX_SERIES",
    "MAX_SERIES_COST",
    "RECURRENCE_MAX_LENGTH",
    "clean_rrule",
    "event_starts",
    "events_starts",
    "local_wall",
    "next_occurrence",
    "occurrences_between",
    "series_cost",
]

RECURRENCE_MAX_LENGTH = 200
_INVALID = "recurrence debe ser una RRULE diaria, semanal, mensual o anual."

# Lo que acepta la regla de un recordatorio. Sin ``COUNT``: la serie guarda solo su próxima
# fecha, así que no hay desde dónde contar (para cortarla está ``UNTIL``).
_DAY = r"(?:[+-]?[1-5])?(?:MO|TU|WE|TH|FR|SA|SU)"
_MONTH_DAY = r"-?(?:[12]\d|3[01]|0?[1-9])"
_MONTH = r"(?:1[0-2]|0?[1-9])"
_PARTS = {
    "FREQ": re.compile(r"DAILY|WEEKLY|MONTHLY|YEARLY"),
    "INTERVAL": re.compile(r"[1-9]\d?"),
    "BYDAY": re.compile(rf"{_DAY}(?:,{_DAY})*"),
    "BYMONTHDAY": re.compile(rf"{_MONTH_DAY}(?:,{_MONTH_DAY})*"),
    "BYMONTH": re.compile(rf"{_MONTH}(?:,{_MONTH})*"),
    "WKST": re.compile(r"MO|TU|WE|TH|FR|SA|SU"),
    "UNTIL": re.compile(r"\d{8}(?:T\d{6}Z?)?"),
}
# Un evento guarda su primera fecha, así que puede contar, y la regla puede decir la hora.
_EVENT_PARTS = {
    **_PARTS,
    "COUNT": re.compile(r"[1-9]\d{0,2}"),
    "BYHOUR": re.compile(r"[01]?\d|2[0-3]"),
    "BYMINUTE": re.compile(r"[0-5]?\d"),
    "BYSECOND": re.compile(r"[0-5]?\d"),
}
_WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
# Hasta dónde se busca la próxima fecha (unos 15.000 días: milisegundos). Alcanza para un 29
# de febrero cada 10 años, el intervalo anual más largo que se acepta.
_HORIZON_DAYS = 366 * 40
_MAX_YEARS = 10
# Con ``COUNT`` hay que contar desde el principio en cada corrida: pasados 10 años, terminó.
_COUNT_DAYS = 366 * 10
# Tope del texto de ``recurrence`` de un evento: lo que acepta la tool (50 líneas de 500).
EVENT_RECURRENCE_MAX_CHARS = 25_000
# Lo que se expande de una cuenta por consulta. Cada evento ya tiene techo, pero cientos de
# ellos armados a propósito suman segundos: van las filas que se leen y el ``series_cost`` entre
# todas.
MAX_SERIES = 100
MAX_SERIES_COST = 100_000


@dataclass(frozen=True)
class _Rule:
    freq: str
    interval: int
    month_days: frozenset[int]
    months: frozenset[int]
    # (0, 0) es «los lunes»; (1, 0), «el primer lunes»; (-1, 0), «el último».
    days: frozenset[tuple[int, int]]
    week_start: int
    until: str | None
    count: int | None
    hour: int | None
    minute: int | None
    second: int | None

    def falls_on(self, day: date, start: date) -> bool:
        """¿La regla, arrancando en ``start``, cae en ``day``?"""
        if self.freq == "DAILY":
            periods = day.toordinal() - start.toordinal()
        elif self.freq == "WEEKLY":
            # El ordinal 1 es un lunes: la semana de ``week_start`` a la que pertenece.
            periods = (day.toordinal() - 1 - self.week_start) // 7 - (
                start.toordinal() - 1 - self.week_start
            ) // 7
        elif self.freq == "MONTHLY":
            periods = (day.year - start.year) * 12 + day.month - start.month
        else:
            periods = day.year - start.year
        if day < start or periods % self.interval:
            return False
        if self.months and day.month not in self.months:
            return False
        if self.month_days:
            length = monthrange(day.year, day.month)[1]
            if day.day not in self.month_days and day.day - length - 1 not in self.month_days:
                return False
        if self.days:
            return self._on_weekday(day)
        if self.month_days or self.freq == "DAILY":
            return True
        # Sin más datos, el día sale de la primera fecha.
        if self.freq == "WEEKLY":
            return day.weekday() == start.weekday()
        if self.freq == "YEARLY" and not self.months and day.month != start.month:
            return False
        return day.day == start.day

    def _on_weekday(self, day: date) -> bool:
        weekday = day.weekday()
        if (0, weekday) in self.days:
            return True
        if self.freq == "YEARLY" and not self.months:
            position, length = day.timetuple().tm_yday, 366 if isleap(day.year) else 365
        else:
            position, length = day.day, monthrange(day.year, day.month)[1]
        from_start, from_end = (position - 1) // 7 + 1, -((length - position) // 7 + 1)
        return (from_start, weekday) in self.days or (from_end, weekday) in self.days


def _parse(body: str, allowed: dict[str, re.Pattern[str]]) -> _Rule:
    """La regla, o ``ValueError`` si tiene algo que no está en ``allowed``."""
    parts: dict[str, str] = {}
    for part in body.split(";"):
        key, _, raw = part.partition("=")
        pattern = allowed.get(key)
        if key in parts or pattern is None or pattern.fullmatch(raw) is None:
            raise ValueError(_INVALID)
        parts[key] = raw
    freq, interval = parts.get("FREQ"), int(parts.get("INTERVAL", 1))
    if freq is None or (freq == "YEARLY" and interval > _MAX_YEARS):
        raise ValueError(_INVALID)
    days = frozenset(
        (int(d[:-2] or 0), _WEEKDAYS.index(d[-2:])) for d in parts.get("BYDAY", "").split(",") if d
    )
    # RFC 5545: «el primer lunes» es de un mes o un año, y una semana no tiene día del mes.
    if (freq in ("DAILY", "WEEKLY") and any(nth for nth, _ in days)) or (
        freq == "WEEKLY" and "BYMONTHDAY" in parts
    ):
        raise ValueError(_INVALID)
    until = parts.get("UNTIL")
    if until is not None:
        _parse_stamp(until, UTC)  # que sea una fecha de verdad

    def number(key: str) -> int | None:
        return int(parts[key]) if key in parts else None

    return _Rule(
        freq=freq,
        interval=interval,
        month_days=frozenset(int(d) for d in parts.get("BYMONTHDAY", "").split(",") if d),
        months=frozenset(int(m) for m in parts.get("BYMONTH", "").split(",") if m),
        days=days,
        week_start=_WEEKDAYS.index(parts.get("WKST", "MO")),
        until=until,
        count=number("COUNT"),
        hour=number("BYHOUR"),
        minute=number("BYMINUTE"),
        second=number("BYSECOND"),
    )


def _parse_stamp(value: str, zone: tzinfo, *, at: time = time()) -> datetime:
    """``YYYYMMDD[THHMMSS[Z]]``: con ``Z`` es UTC; si no, hora local de ``zone``.

    Una fecha sola toma la hora ``at``.
    """
    if value.endswith("Z"):
        return datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
    if "T" in value:
        return datetime.strptime(value, "%Y%m%dT%H%M%S").replace(tzinfo=zone)
    return datetime.combine(datetime.strptime(value, "%Y%m%d").date(), at, tzinfo=zone)


def local_wall(at: datetime, tz: str) -> datetime:
    """``at`` como lo marca el reloj de ``tz``, sin huso (uno que ya viene sin huso queda igual)."""
    if at.tzinfo is None:
        return at
    return at.astimezone(ZoneInfo(tz_or_app(tz))).replace(tzinfo=None)


def _dates(
    rule: _Rule, start: datetime, zone: ZoneInfo, *, first: date, last: date
) -> Iterator[datetime]:
    """Las fechas de ``rule`` (en UTC) entre los días ``first`` y ``last``, en orden.

    ``start`` es la primera fecha según el reloj de ``zone``: da la hora y el punto de partida.
    """
    from_day = start.date()
    wall = start.time().replace(
        hour=start.hour if rule.hour is None else rule.hour,
        minute=start.minute if rule.minute is None else rule.minute,
        second=start.second if rule.second is None else rule.second,
        microsecond=0,
    )
    until = rule.until and _parse_stamp(rule.until, zone, at=time(23, 59, 59))
    first_wall = start.replace(microsecond=0)
    seen = 0
    day = max(first, from_day)
    if rule.count is not None:
        if (first - from_day).days > _COUNT_DAYS:
            return
        day = from_day
    for ordinal in range(day.toordinal(), last.toordinal() + 1):
        day = date.fromordinal(ordinal)
        # Con ``BYHOUR``, la del primer día puede caer antes de que empiece el evento.
        if not rule.falls_on(day, from_day) or datetime.combine(day, wall) < first_wall:
            continue
        seen += 1
        if rule.count is not None and seen > rule.count:
            return
        at = datetime.combine(day, wall, tzinfo=zone)
        if until and at > until:
            return
        if day >= first:
            yield at.astimezone(UTC)


def clean_rrule(value: str) -> str:
    """La regla normalizada (``RRULE:FREQ=DAILY``), o ``ValueError`` si no se acepta."""
    body = value.strip().upper().removeprefix("RRULE:").rstrip(";")
    try:
        _parse(body, _PARTS)
    except ValueError:
        raise ValueError(_INVALID) from None
    return f"RRULE:{body}"


def next_occurrence(
    rule: str, start: datetime, *, tz: str, after: datetime, inclusive: bool = False
) -> datetime | None:
    """La primera fecha de ``rule`` después de ``after``, o ``None`` si no hay ninguna más.

    ``start`` (un instante, o la hora de reloj de ``tz`` sin huso) da la hora del día y, si la
    regla no lo dice, el día de la semana o del mes. Con ``inclusive``, ``after`` también
    vale. Al segundo: las reglas no tienen fracciones.
    """
    zone = ZoneInfo(tz_or_app(tz))
    parsed = _parse(rule.removeprefix("RRULE:"), _PARTS)
    if inclusive:
        after = after.replace(microsecond=0) - timedelta(seconds=1)
    try:
        wall = local_wall(start, zone.key)
        first = max(after.astimezone(zone).date(), wall.date())
        last = date.fromordinal(min(first.toordinal() + _HORIZON_DAYS, date.max.toordinal()))
        dates = _dates(parsed, wall, zone, first=first, last=last)
        return next((at for at in dates if at > after), None)
    except OverflowError:  # más allá del año 9999
        return None


def occurrences_between(
    lines: Iterable[str], start: datetime, *, tz: str, from_dt: datetime, to_dt: datetime
) -> list[datetime]:
    """Las fechas de un evento repetido en ``[from_dt, to_dt)``, sin las exceptuadas.

    ``lines`` son las de ``calendar_events.recurrence``: una ``RRULE``, ``RDATE`` y ``EXDATE``.
    ``ValueError`` si alguna no se puede evaluar.
    """
    zone = ZoneInfo(tz_or_app(tz))
    wall = local_wall(start, zone.key)
    parsed: _Rule | None = None
    found: set[datetime] = set()
    excluded: set[datetime] = set()
    excluded_days: set[date] = set()
    budget = EVENT_RECURRENCE_MAX_CHARS
    for line in lines:
        budget -= len(line)
        name, _, value = line.strip().upper().rpartition(":")
        prop, _, params = name.partition(";")
        if budget < 0 or prop not in ("", "RRULE", "RDATE", "EXDATE"):
            raise ValueError(_INVALID)
        if prop in ("", "RRULE"):
            if parsed is not None:
                raise ValueError(_INVALID)
            parsed = _parse(value.rstrip(";"), _EVENT_PARTS)
            continue
        # El huso distingue mayúsculas: sale de la línea original.
        at = line.upper().find("TZID=")
        tzid = re.split(r"[;:]", line[at + 5 :])[0] if "TZID=" in params else tz
        for stamp in (v.strip() for v in value.split(",")):
            when = _parse_stamp(stamp, ZoneInfo(tz_or_app(tzid)), at=wall.time())
            # En UTC: entre husos distintos, Python no iguala una hora repetida o inexistente.
            if prop == "RDATE":
                found.add(when.astimezone(UTC))
            elif "T" in stamp:
                excluded.add(when.astimezone(UTC))
            else:
                excluded_days.add(when.date())
    if parsed is not None:
        first, last = from_dt.astimezone(zone).date(), to_dt.astimezone(zone).date()
        found.update(_dates(parsed, wall, zone, first=first, last=last))
    else:
        found.add(start.astimezone(UTC))
    return sorted(
        at
        for at in found - excluded
        if from_dt <= at < to_dt and at.astimezone(zone).date() not in excluded_days
    )


def event_starts(
    start_at: datetime,
    lines: Iterable[str] | None,
    *,
    tz: str,
    from_dt: datetime,
    to_dt: datetime,
) -> list[datetime]:
    """Los inicios de un evento de la agenda en ``[from_dt, to_dt)``, se repita o no.

    Si la regla no se puede evaluar (una por hora, una línea rara), cuenta su primera fecha:
    es preferible a dejar sin aviso un evento que existe.
    """
    if lines:
        try:
            return occurrences_between(lines, start_at, tz=tz, from_dt=from_dt, to_dt=to_dt)
        except (ValueError, OverflowError):
            pass
    return [start_at] if from_dt <= start_at < to_dt else []


def series_cost(start_at: datetime, lines: Sequence[str], from_dt: datetime) -> int:
    """Lo que cuesta expandirlo: su texto y, con ``COUNT``, los días que hay que contar.

    Un día cuesta como dos caracteres.
    """
    cost = sum(map(len, lines))
    if any("COUNT" in line.upper() for line in lines):
        cost += 2 * min(max((from_dt - start_at).days, 0), _COUNT_DAYS)
    return cost


def events_starts(
    events: Iterable[tuple[datetime, Sequence[str] | None, str | None]],
    *,
    tz: str,
    from_dt: datetime,
    to_dt: datetime,
) -> list[list[datetime]]:
    """``event_starts`` de varios eventos de una cuenta: ``(primera fecha, líneas, huso)``.

    ``tz`` es el huso de los que no traen uno. Pasado el ``MAX_SERIES_COST`` entre todos, los
    que siguen cuentan solo su primera fecha, como los que no se pueden evaluar.
    """
    found = []
    budget = MAX_SERIES_COST
    for start_at, lines, zone in events:
        budget -= series_cost(start_at, lines or (), from_dt)
        found.append(
            event_starts(
                start_at,
                lines if budget >= 0 else None,
                tz=tz_or_app(zone or tz),
                from_dt=from_dt,
                to_dt=to_dt,
            )
        )
    return found
