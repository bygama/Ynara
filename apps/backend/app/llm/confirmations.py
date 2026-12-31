"""La confirmación de una acción simple, escrita por el backend.

«Agendame reunión con Ana mañana de 15 a 16» se cierra con lo que quedó guardado, sin otra
llamada al modelo: la respuesta sale antes y no puede decir una hora distinta de la real.

``confirmation`` contesta solo si entiende el pedido entero: el verbo tiene que ser el de la
acción; el día, la hora y la duración, a lo sumo uno de cada uno y los que se guardaron; y las
demás palabras, del título, del lugar o de una lista corta. Si sobra una sola («¿llego bien?»,
«y avisame», «todos los martes») devuelve ``None`` y contesta el modelo, como siempre. También
ante una pregunta, algo de salud o de un momento difícil, una hora que la persona no dijo, dos
acciones, un error o un freno.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import NamedTuple
from zoneinfo import ZoneInfo

from app.llm.health_topics import mentions_health
from app.llm.prompts.datetime_context import MONTHS_ES, WEEKDAYS_ES

_MAX_REQUEST_CHARS = 120
_MAX_PLACE_CHARS = 80
_DEFAULT_MINUTES = 60
_ALL_DAY_MINUTES = 1440

_PLAIN_REQUEST = re.compile(r"[a-z0-9 ,.:!¡\"«»]+")
_MARKUP = re.compile(r"[\r\n*_`#\[\]<>|~\\]")
# Una línea seca queda mal acá, aunque el pedido sea simple.
_HARD_MOMENT = re.compile(
    r"\b(?:velorio|velatorio|entierro|funeral|sepelio|cementerio|crematorio|cenizas|denuncia\w*"
    r"|abogad[oa]s?|juicio|juzgado|fiscalia|comisaria|divorcio|testamento|despedi\w*"
    r"|despidos?|perimetral|restriccion|separacion|violencia|desalojo|misa|responso"
    r"|regalar tod\w*|todas? mis? cosas?)\b"
)

_FILLER = frozenset(
    "a al el la de del en para por favor porfa me mi un una che hola gracias ynara".split()
)


def _plain(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text.casefold())
    plain = "".join(char for char in folded if not unicodedata.combining(char))
    return re.sub(r" +", " ", plain).strip()


def _verbs(*stems: str) -> re.Pattern[str]:
    return re.compile(rf"(?:{'|'.join(stems)})(?:me)?(?:lo|la)?")


class _Kind(NamedTuple):
    """Cómo se pide una acción: sus verbos y las demás palabras que puede traer el pedido."""

    verbs: re.Pattern[str]
    words: frozenset[str]
    # Los argumentos que la frase cuenta enteros; ``None``: cualquiera.
    tells: frozenset[str] | None = None


_EVENT_WORDS = frozenset({"agenda", "calendario", "evento"})
_TASK_WORDS = frozenset({"tarea", "lista"})
_REMINDER_WORDS = frozenset({"recordatorio"})
_ADD = ("agenda", "pone", "anota", "suma", "agrega", "reserva")
_DELETE = ("borra", "elimina", "saca", "cancela", "quita")
_MOVE = ("pasa", "move", "mueve", "cambia", "corre")

_KINDS = {
    "calendar.create_event": _Kind(_verbs(*_ADD), _EVENT_WORDS | {"tengo", "voy"}),
    "calendar.update_event": _Kind(
        _verbs(*_MOVE), _EVENT_WORDS, frozenset({"event_id", "start_at", "duration_min"})
    ),
    "calendar.delete_event": _Kind(_verbs(*_DELETE), _EVENT_WORDS),
    "task.create_task": _Kind(
        _verbs(*_ADD),
        _TASK_WORDS | {"mis", "tareas", "pendientes"},
        frozenset({"title", "scheduled_at", "mode"}),
    ),
    "task.complete_task": _Kind(
        _verbs("tacha", "marca", "completa", "hice", "termine"),
        _TASK_WORDS | {"ya", "como", "hecha", "hecho"},
    ),
    "task.delete_task": _Kind(_verbs(*_DELETE), _TASK_WORDS),
    "reminder.set": _Kind(
        _verbs("recorda", "acorda", "acordar", "pone"), _REMINDER_WORDS | {"que", "haceme"}
    ),
    "reminder.update": _Kind(_verbs(*_MOVE), _REMINDER_WORDS, frozenset({"reminder_id", "when"})),
    "reminder.cancel": _Kind(_verbs(*_DELETE), _REMINDER_WORDS),
}
_READS = frozenset({"calendar.list_events", "task.list_tasks", "reminder.list"})
_MOVES = frozenset({"calendar.update_event", "reminder.update"})

_DAY_NAMES = [_plain(name) for name in WEEKDAYS_ES]
_AT = r"(\d{1,2})(?:[:.](\d{2}))?"
_PART = r"(?: de la (manana|tarde|noche))?\b"
# Lo que se lee del pedido, en este orden: cada uno se saca del texto y puede estar una vez.
_RANGE = re.compile(rf"\b(?:de|desde)(?: las?)? {_AT} (?:a|hasta)(?: las?)? {_AT}(?: ?hs)?{_PART}")
_TIME = re.compile(
    rf"\ba las? {_AT}(?: ?(?:hs|h|hrs))?{_PART}"
    rf"|\b{_AT} ?(?:hs|h|hrs)\b{_PART}|\b(\d{{1,2}})[:.](\d{{2}})\b{_PART}"
)
_NOON = re.compile(r"\bal mediodia\b")
_LENGTH = re.compile(r"\b(\d{1,3}) ?(horas?|min|minutos)\b")
_NEAR_DAY = re.compile(r"\b(?:(hoy)|(pasado manana)|(manana)|esta (tarde|noche))\b")
_DATE = re.compile(
    rf"\b(?:(?:el |este )?({'|'.join(_DAY_NAMES)})(?: (\d{{1,2}}))?"
    r"|(?:el|del) (?:dia )?(\d{1,2}))"
    rf"(?: de ({'|'.join(MONTHS_ES[1:])})(?: del? (\d{{4}}))?)?\b"
)
# «Los viernes» se repite, aunque «los» esté en el título.
_EVERY_WEEK = re.compile(rf"\blos (?:{'|'.join(_DAY_NAMES)})\b")
_TOKEN = re.compile(r"[a-z]+|\d+")


class _Saved(NamedTuple):
    """Cuándo quedó, en el huso de la persona."""

    start: datetime
    end: datetime | None
    all_day: bool


def confirmation(
    actions: Sequence[Mapping[str, object]], *, request: str, now: datetime, tz: str
) -> str | None:
    """El texto que cierra el turno, o ``None`` si lo tiene que escribir el modelo.

    ``actions`` son las del turno hasta acá, con su resultado; ``request``, el mensaje de la
    persona; ``now``, la hora en su huso ``tz``.
    """
    try:
        return _confirmation(actions, request=request, now=now, tz=tz)
    except (ValueError, OverflowError):
        # Una fecha en el borde del calendario: la acción ya está hecha, no se tira el turno.
        return None


def _confirmation(
    actions: Sequence[Mapping[str, object]], *, request: str, now: datetime, tz: str
) -> str | None:
    if not actions:
        return None
    *before, action = actions
    name, arguments, result = str(action["name"]), action["arguments"], action["result"]
    kind = _KINDS.get(name)
    if kind is None or not isinstance(arguments, Mapping) or not isinstance(result, Mapping):
        return None
    if kind.tells is not None and not arguments.keys() <= kind.tells:
        return None
    creates = result.get("created") is True
    if "error" in result or not (creates or result.get("changed") is True or "deleted" in result):
        return None
    # Antes de un cambio solo pudo buscar qué cambiar, y haberlo revisado todo. Un alta que
    # antes miró la agenda puede haber visto algo a esa hora.
    if (creates and before) or any(not _is_full_read(earlier) for earlier in before):
        return None

    deleted = result.get("deleted")
    row = deleted if isinstance(deleted, Mapping) else result
    title = str(row.get("title") or row.get("text") or "").strip()
    place = str(row.get("location") or "").strip()
    if (
        not title
        or _MARKUP.search(title + place)
        or len(place) > _MAX_PLACE_CHARS
        or row.get("recurrence")
        or row.get("series_id")
        or row.get("time_zone") not in (None, tz)
        or (name == "task.complete_task" and row.get("status") != "done")
    ):
        return None

    text = _plain(request)
    if not 0 < len(text) <= _MAX_REQUEST_CHARS or not _PLAIN_REQUEST.fullmatch(text):
        return None
    if _EVERY_WEEK.search(text):
        return None
    if any(mentions_health(said) or _HARD_MOMENT.search(_plain(said)) for said in (request, title)):
        return None
    saved = _saved(row, tz)
    if saved is not None and "deleted" not in result and _is_past(saved, now):
        return None
    asked = _read(text)
    if not (_is_day(asked, saved, now) and _is_time(asked, saved) and _is_length(asked, saved)):
        return None
    if not _is_all_understood(asked.rest, kind, title, place):
        return None
    says_when = name in _MOVES or creates
    if says_when and saved and not saved.all_day and asked.start is None:
        # La hora la puso el modelo: lo cuenta él.
        return None
    if name in _MOVES and (saved is None or _shares_day(before, row, saved, tz)):
        return None
    has_length = asked.end is not None or asked.minutes is not None
    return _sentence(name, f"«{title}»", saved, now, has_length=has_length, place=place)


def _sentence(
    name: str, title: str, saved: _Saved | None, now: datetime, *, has_length: bool, place: str
) -> str | None:
    when = _when(saved, now) if saved else None
    if saved and when is None:
        return None
    was = f", que era para {when}" if when else ""
    match name:
        case "task.complete_task":
            return f"Listo, taché {title}{was}."
        case "task.delete_task":
            return f"Listo, borré la tarea {title}{was}."
        case "calendar.delete_event" if when:
            return f"Listo, borré {title}{was}."
        case "reminder.cancel":
            return f"Listo, cancelé el recordatorio {title}{was}."
        case "task.create_task" if saved is None:
            return f"Listo, anoté {title}."
    if saved is None:
        return None
    where = f" Lugar: {place}." if place else ""
    match name:
        case "calendar.create_event":
            if saved.all_day or has_length:
                return f"Listo, agendé {title} para {when}.{where}"
            if _minutes(saved) != _DEFAULT_MINUTES:
                return None
            start = f"{_day(saved.start, now)} a {_hour(saved.start)}"
            return f"Listo, agendé {title} para {start}.{where} Le puse una hora de duración."
        case "calendar.update_event":
            return f"Listo, {title} quedó para {when}."
        case "task.create_task":
            return f"Listo, anoté {title} para {when}."
        case "reminder.set":
            return f"Listo, anoté el recordatorio {title} para {when}."
        case "reminder.update":
            return f"Listo, el recordatorio {title} quedó para {when}."
    return None


class _Asked(NamedTuple):
    """Lo que el pedido dice de cuándo, y el texto que queda sin eso."""

    rest: str
    day: re.Match[str] | None = None
    near: re.Match[str] | None = None
    start: tuple[int, int] | None = None
    end: tuple[int, int] | None = None
    minutes: int | None = None


def _read(text: str) -> _Asked:
    """Lee la hora, la duración y el día. Lo que esté dos veces queda en ``rest``."""
    start = end = minutes = None
    rest, span = _take(_RANGE, text)
    time = noon = length = None
    if span is None:
        rest, time = _take(_TIME, rest)
    if span is None and time is None:
        rest, noon = _take(_NOON, rest)
    rest, length = _take(_LENGTH, rest)
    rest, near = _take(_NEAR_DAY, rest)
    day = None
    if near is None:
        rest, day = _take(_DATE, rest)
    part = near[4] if near else None
    if span:
        start = _clock(span[1], span[2], span[5] or part)
        end = _clock(span[3], span[4], span[5] or part)
    elif time:
        hour, minute, said = next(
            time.group(i, i + 1, i + 2) for i in (1, 4, 7) if time[i] is not None
        )
        start = _clock(hour, minute, said or part)
    elif noon:
        start = (12, 0)
    if length:
        minutes = int(length[1]) * (1 if length[2].startswith("min") else 60)
    return _Asked(rest, day, near, start, end, minutes)


def _take(pattern: re.Pattern[str], text: str) -> tuple[str, re.Match[str] | None]:
    """El texto sin la primera coincidencia, y la coincidencia."""
    found = pattern.search(text)
    # La coma deja un corte: lo de antes y lo de después no se leen juntos.
    return (f"{text[: found.start()]},{text[found.end() :]}", found) if found else (text, None)


def _clock(hour: str, minute: str | None, part: str | None) -> tuple[int, int]:
    late = part in ("tarde", "noche") and int(hour) < 12
    return int(hour) + (12 if late else 0), int(minute or 0)


def _is_day(asked: _Asked, saved: _Saved | None, now: datetime) -> bool:
    """Si el día que dijo es el que se guardó, o no dijo ninguno."""
    if asked.near is None and asked.day is None:
        return True
    if saved is None:
        return False
    days = (saved.start.date() - now.date()).days
    if asked.near:
        return days == (2 if asked.near[2] else 1 if asked.near[3] else 0)
    if asked.day is None:
        return False
    name, with_name, alone, month, year = asked.day.groups()
    number = with_name or alone
    return (
        (name is None or name == _DAY_NAMES[saved.start.weekday()])
        and (number is None or int(number) == saved.start.day)
        and (month is None or month == MONTHS_ES[saved.start.month])
        and (year is None or int(year) == saved.start.year)
        # Sin el mes, es el que viene.
        and (month is not None or 0 <= days <= (31 if number else 7))
    )


def _is_time(asked: _Asked, saved: _Saved | None) -> bool:
    if asked.start is None:
        # «Esta noche», sin hora, no es todo el día.
        return not (asked.near and asked.near[4])
    if saved is None or saved.all_day or asked.start != (saved.start.hour, saved.start.minute):
        return False
    return asked.end is None or (
        saved.end is not None and asked.end == (saved.end.hour, saved.end.minute)
    )


def _is_length(asked: _Asked, saved: _Saved | None) -> bool:
    if asked.minutes is None:
        return True
    return saved is not None and saved.end is not None and asked.minutes == _minutes(saved)


def _is_all_understood(rest: str, kind: _Kind, title: str, place: str) -> bool:
    """Si lo demás es el verbo, algo del título o del lugar, y palabras que no piden nada."""
    title_words = _TOKEN.findall(_plain(title))
    content = title_words + _TOKEN.findall(_plain(place))
    tokens = _TOKEN.findall(rest)
    allowed = set(content) | kind.words | _FILLER
    return (
        any(kind.verbs.fullmatch(token) for token in tokens)
        # Tiene que nombrar la cosa: «borrá la agenda de mañana» son todas.
        and any(token in title_words and token not in _FILLER for token in tokens)
        and all(token in allowed or kind.verbs.fullmatch(token) for token in tokens)
        # Un número, tantas veces como esté en el título o el lugar.
        and all(tokens.count(t) <= content.count(t) for t in tokens if t.isdigit())
    )


def _is_full_read(action: Mapping[str, object]) -> bool:
    result = action["result"]
    if action["name"] not in _READS or not isinstance(result, Mapping) or "error" in result:
        return False
    # La nota de la agenda dice que quedó algo sin mirar; la de recordatorios va siempre.
    return action["name"] != "calendar.list_events" or "note" not in result


def _shares_day(
    reads: Sequence[Mapping[str, object]], row: Mapping[str, object], saved: _Saved, tz: str
) -> bool:
    """Si lo que leyó mostraba otro evento el día nuevo: puede pisarse, y lo cuenta el modelo."""
    for read in reads:
        result = read["result"]
        events = result.get("events") if isinstance(result, Mapping) else None
        for event in events if isinstance(events, list) else ():
            other = _saved(event, tz)
            if (
                other
                and event.get("id") != row.get("id")
                and other.start.date() == saved.start.date()
            ):
                return True
    return False


def _saved(row: Mapping[str, object], tz: str) -> _Saved | None:
    at = row.get("start_at") or row.get("remind_at") or row.get("scheduled_at")
    if at is None:
        return None
    start = datetime.fromisoformat(str(at)).astimezone(ZoneInfo(tz))
    minutes = row.get("duration_min")
    end = None
    if "start_at" in row and isinstance(minutes, int):
        utc = start.astimezone(ZoneInfo("UTC")) + timedelta(minutes=minutes)
        end = utc.astimezone(ZoneInfo(tz))
    return _Saved(start, end, bool(row.get("all_day")))


def _is_past(saved: _Saved, now: datetime) -> bool:
    return saved.start.date() < now.date() if saved.all_day else saved.start < now


def _minutes(saved: _Saved) -> int:
    utc = ZoneInfo("UTC")
    end = saved.end or saved.start
    return int((end.astimezone(utc) - saved.start.astimezone(utc)).total_seconds() // 60)


def _when(saved: _Saved, now: datetime) -> str | None:
    """«mañana a las 09:00», o ``None`` si no se puede decir simple."""
    day = _day(saved.start, now)
    if saved.all_day:
        one_day = saved.end is None or _minutes(saved) == _ALL_DAY_MINUTES
        return f"{day}, todo el día" if one_day else None
    if saved.end is None:
        return f"{day} a {_hour(saved.start)}"
    if saved.end.date() != saved.start.date():
        return None
    return f"{day} de {saved.start:%H:%M} a {saved.end:%H:%M}"


def _hour(at: datetime) -> str:
    return f"{'la' if at.hour == 1 else 'las'} {at:%H:%M}"


def _day(at: datetime, now: datetime) -> str:
    days = (at.date() - now.date()).days
    if days in (0, 1, 2):
        return ("hoy", "mañana", "pasado mañana")[days]
    year = f" de {at.year}" if at.year != now.year else ""
    return f"el {WEEKDAYS_ES[at.weekday()]} {at.day} de {MONTHS_ES[at.month]}{year}"
