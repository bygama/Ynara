"""Tools del namespace ``calendar`` (M6 stubs + Fase E real, ADR-021).

DOS familias en este módulo, una por superficie:

1. STUBS sin efecto (``CreateEventTool`` / ``ListEventsTool``): los del
   ``default_registry()`` (M6). Validan args y devuelven ``not_wired``. Los usa
   el **playground observado** (ADR-019 D2: invariante de no-efecto — el operador
   ve al agente decidir tools a CERO efecto). Se quedan tal cual: cambiarlos
   rompería esa invariante (y su test guardián).

2. TOOLS REALES stateful (``AgentCreateEventTool`` / ``AgentListEventsTool``,
   Fase E ADR-021): reciben un ``CalendarEventStore`` ligado a ``(session,
   user_id)`` y ESCRIBEN/LEEN ``calendar_events`` de verdad. Espejan EXACTAMENTE
   el patrón de las memory tools reales (``MemoryUpdateTool`` etc.): el store
   viaja por closure de constructor, el ``user_id`` NUNCA como argumento (igual
   que la memoria; ``extra='forbid'`` lo impide). Las consume SOLO la **pasada
   asíncrona del agente** vía ``calendar_registry(store)``, no el default.

Ambas familias comparten ``name``/``namespace`` (``calendar.create_event`` /
``calendar.list_events``): el modelo ve el mismo contrato; lo que cambia es si la
tool tiene efecto, decidido por QUÉ registry se arma (default observado vs
calendar real), igual que memory.* (stub en default, real en memory_registry).

Args reales que espejan ``EventCreate`` (``app/schemas/calendar_event.py``):
``title`` / ``start_at`` (+ ``duration_min``, que si no viene vale 60, o 1440 con
``all_day``, y ``mode`` / ``all_day`` / ``location`` / ``time_zone`` / ``recurrence``
opcionales). La invariante ADR-023
(``recurrence`` ⇒ ``time_zone``) se reusa del schema de dominio (un solo lugar).

El JSON Schema OpenAI de cada tool se deriva del propio modelo Pydantic
(``tool_schema``), asi hay una sola fuente de verdad para validacion y para
lo que ve el modelo. Los errores de validacion vuelven como dict estructurado
(``tool_error``), nunca como excepcion.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from pydantic_core import PydanticCustomError

from app.core.constants import APP_TIMEZONE
from app.core.recurrence import event_starts, local_wall
from app.core.timezones import tz_or_app, validate_iana_tz
from app.enums import EventSource, EventStatus, Mode
from app.llm.tools.base import (
    AGENT_LIST_RESULT_LIMIT,
    IsoDatetime,
    confirmation_required,
    first_validation_error,
    localize_naive,
    not_wired_result,
    tool_error,
    tool_schema,
    tz_context,
)
from app.llm.tools.duplicates import (
    SCAN_LIMIT,
    TurnStops,
    already_there,
    duplicate_result,
    identical_title,
    similar_title,
    which_one,
)
from app.schemas.base import NO_NUL
from app.schemas.calendar_event import EventCreate, _validate_recurrence_needs_time_zone
from app.services.calendar import (
    CalendarEventStore,
    EventReadOnlyError,
    RecurrenceNeedsTimeZoneError,
)

if TYPE_CHECKING:
    # Import perezoso en runtime (ver ``calendar_registry``): ``registry.py`` importa
    # ESTE módulo para los stubs del ``default_registry()``, así que importar
    # ``ToolRegistry`` a nivel de módulo cerraría un ciclo de import. La anotación de
    # tipo se resuelve solo en type-checking (no en runtime).
    from app.llm.tools.registry import ToolRegistry

_NAMESPACE = "calendar"
_DETAIL = "calendar backend pendiente"


def _for_model(event: dict[str, object]) -> dict[str, object]:
    """El evento como lo ve el modelo: sin las notas ni el enlace de la reunión.

    Son de la persona y de la pantalla: no salen al proveedor del modelo.
    """
    return {key: value for key, value in event.items() if key not in ("notes", "meeting_url")}


# Duración de un evento que el usuario agenda sin decir cuánto dura. Con la duración
# obligatoria, el modelo frenaba el turno para preguntarla o la inventaba. Un evento de
# día completo cuenta su duración en días (ADR-023), así que sin duración dura uno.
DEFAULT_EVENT_DURATION_MIN = 60
ALL_DAY_EVENT_DURATION_MIN = 1440


class _CreateEventArgs(BaseModel):
    """Argumentos de ``calendar.create_event`` (Pydantic v2 strict).

    Las tool calls llegan como JSON: los ``datetime`` se mandan como strings
    ISO 8601 (tipo ``IsoDatetime``, que rechaza epoch numerico); el resto
    (``str``, ``list``) mantiene la validacion strict del modelo.
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    title: str
    start: IsoDatetime
    end: IsoDatetime
    attendees: list[str] | None = None


class _ListEventsArgs(BaseModel):
    """Argumentos de ``calendar.list_events`` (Pydantic v2 strict).

    ``from_dt`` / ``to_dt`` aceptan strings ISO 8601 (ver ``_CreateEventArgs``).
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    from_dt: IsoDatetime
    to_dt: IsoDatetime


class CreateEventTool:
    """Agenda un evento en el calendario del usuario.

    TODO: cablear backend real (Google Calendar / CalDAV). Por ahora valida
    los argumentos y devuelve un stub estructurado.
    """

    name = f"{_NAMESPACE}.create_event"
    namespace = _NAMESPACE
    description = "Agenda un evento en el calendario del usuario."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_CreateEventArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _CreateEventArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


class ListEventsTool:
    """Lista eventos del calendario en una ventana de tiempo.

    TODO: cablear backend real (Google Calendar / CalDAV). Por ahora valida
    los argumentos y devuelve un stub estructurado.
    """

    name = f"{_NAMESPACE}.list_events"
    namespace = _NAMESPACE
    description = "Lista eventos del calendario en una ventana de tiempo."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_ListEventsArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _ListEventsArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


# ===========================================================================
# Tools REALES con efecto (Fase E, ADR-021) — escriben/leen calendar_events
# ===========================================================================
#
# Stateful: reciben un ``CalendarEventStore`` ligado a ``(session, user_id)`` por
# closure de constructor (mismo patrón que ``MemoryUpdateTool(store)``). El
# ``user_id`` NUNCA viaja como argumento (el store ya lo tiene; ``extra='forbid'``
# lo bloquea). Las consume SOLO ``calendar_registry(store)`` (la pasada async del
# agente), no ``default_registry()`` (que sigue con los stubs no-op del playground).


def _check_iana_time_zone(v: object) -> object:
    """``time_zone`` de una tool: un identificador IANA real o ``None``.

    Un string que no es IANA (p.ej. "UTC+3") levanta ``PydanticCustomError``, que el
    ``execute`` pasa por ``first_validation_error`` (solo ``loc``/``type``, nunca el valor —
    regla #4).
    """
    if v is not None:
        try:
            validate_iana_tz(str(v))
        except ValueError:
            # ``from None`` (B904): corta el encadenamiento para que el traceback NO
            # arrastre el valor inválido del usuario (regla #4). El ctx del custom error
            # solo lleva loc/type, nunca el string original.
            raise PydanticCustomError(
                "invalid_time_zone",
                "time_zone debe ser un identificador IANA válido.",
            ) from None
    return v


class _AgentCreateEventArgs(BaseModel):
    """Argumentos REALES de ``calendar.create_event`` — espejan ``EventCreate``.

    Construyen el ``EventCreate`` de ``POST /v1/events`` (``app/schemas/calendar_event.py``):
    ``title`` no vacío + ``start_at`` (ISO 8601, vía ``IsoDatetime`` que rechaza
    epoch numérico), con ``duration_min`` / ``mode`` / ``all_day`` / ``location`` /
    ``time_zone`` / ``recurrence`` opcionales. A diferencia del endpoint, ``duration_min``
    puede faltar (o venir ``null``): vale ``DEFAULT_EVENT_DURATION_MIN``, o
    ``ALL_DAY_EVENT_DURATION_MIN`` con ``all_day``. ``status`` NO se acepta (lo fija el
    store en ``confirmed``). La invariante ADR-023 (``recurrence`` ⇒ ``time_zone``)
    se valida con la MISMA función del schema de dominio (un solo lugar).

    ``extra='forbid'``: ``user_id`` (u otro campo) NO puede inyectarse por argumento
    (el store ya está ligado al ``user_id``; pasarlo permitiría agendar para otro
    usuario). Un extra desconocido es ``invalid_arguments``.

    ``strict=False`` (MISMO patrón que ``EventCreate`` / ``ChatHttpRequest``, ver
    ``_WIRE_REQUEST_CONFIG`` en ``app/schemas/calendar_event.py``): las tool calls
    llegan como JSON, así que ``mode`` viaja como string (``"productividad"``) y debe
    coercionarse a ``Mode``. Con ``strict=True`` un string no es instancia de ``Mode``
    y fallaría. El epoch numérico en ``start_at`` SIGUE rechazándose porque
    ``IsoDatetime`` usa un ``BeforeValidator`` que exige string ISO / datetime nativo
    (independiente de ``strict``). ``Field(gt=0)`` mantiene ``duration_min`` positivo.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    # Cotas superiores LLM-fed (defensa en profundidad): estos args los llena el modelo
    # del alias agente, así que se ACOTAN para que un título de 50KB, una duración
    # absurda o una lista de recurrencia gigante no lleguen al store / la DB.
    # ``EventCreate`` (el dominio de #402) NO lleva estos caps (su contrato es el del
    # front, "Pydantic gana"); el cap vive SOLO en la superficie del agente, que es la
    # no confiable.
    title: Annotated[str, Field(min_length=1, max_length=200), NO_NUL]
    start_at: IsoDatetime
    # 43200 = un mes en minutos (30 días * 24h * 60min): cota razonable para un único
    # bloque de evento; sigue ``gt=0`` (entero positivo, mismo piso que ``EventCreate``).
    # ``None`` (ausente o ``null`` explícito) lo completa ``_fill_default_duration``.
    duration_min: Annotated[int, Field(gt=0, le=43200)] | None = Field(
        default=None,
        description=(
            "Duración en minutos. Si el usuario no la dice, no la mandes: vale "
            f"{DEFAULT_EVENT_DURATION_MIN}, o {ALL_DAY_EVENT_DURATION_MIN} si es all_day."
        ),
    )
    mode: Mode | None = None
    # Eventos de día completo (cumpleaños / feriados): el agente puede agendarlos.
    # Default ``False``, mismo piso que ``EventCreate.all_day``.
    all_day: bool = False
    location: Annotated[str, Field(max_length=500), NO_NUL] | None = None
    time_zone: Annotated[str, Field(max_length=64)] | None = None
    # Lista de reglas RRULE acotada: como máximo 50 ítems, cada uno ≤ 500 chars.
    recurrence: list[Annotated[str, Field(max_length=500), NO_NUL]] | None = Field(
        default=None,
        max_length=50,
        description=(
            "Solo si se repite (con time_zone): una RRULE diaria, semanal, mensual o anual, con "
            "INTERVAL, BYDAY, BYMONTHDAY, BYMONTH, COUNT o UNTIL, y EXDATE para saltear fechas. "
            "Con otra cosa (BYSETPOS, varias horas por día) avisa solo la primera vez."
        ),
    )

    @field_validator("time_zone", mode="before")
    @classmethod
    def _check_time_zone_iana(cls, v: object) -> object:
        # Validación IANA vía ``validate_iana_tz`` (sede única en ``app/core/timezones.py``).
        return _check_iana_time_zone(v)

    @model_validator(mode="after")
    def _fill_default_duration(self) -> _AgentCreateEventArgs:
        if self.duration_min is None:
            self.duration_min = (
                ALL_DAY_EVENT_DURATION_MIN if self.all_day else DEFAULT_EVENT_DURATION_MIN
            )
        return self

    @model_validator(mode="after")
    def _check_recurrence_time_zone(self) -> _AgentCreateEventArgs:
        # Misma sede que ``EventCreate`` / el router de eventos: recurrencia no vacía
        # exige ``time_zone`` (ADR-023). Reusar la función evita duplicar la regla.
        _validate_recurrence_needs_time_zone(self.recurrence, self.time_zone)
        return self


class _AgentListEventsArgs(BaseModel):
    """Argumentos REALES de ``calendar.list_events`` (ventana ``[from_dt, to_dt)``).

    La ventana debe ser no vacía: ``from_dt < to_dt``. Como estos args los llena el
    LLM, una ventana invertida (o de ancho cero) se rechaza acá en vez de delegar al
    store una consulta sin sentido.
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    from_dt: IsoDatetime
    to_dt: IsoDatetime

    @model_validator(mode="after")
    def _check_window_order(self) -> _AgentListEventsArgs:
        # ``PydanticCustomError`` (no ``ValueError`` pelado): el ``execute`` atrapa el
        # ``ValidationError`` y lo pasa por ``first_validation_error`` (que solo usa
        # ``loc``/``type``, nunca el valor — regla #4). Usar el custom error mantiene un
        # ``type`` estable y serializable (mismo patrón que ``_validate_recurrence_*``),
        # así no hay datos del usuario ni objetos no serializables en el ``ctx``.
        if self.from_dt >= self.to_dt:
            raise PydanticCustomError(
                "from_dt_after_to_dt",
                "from_dt debe ser anterior a to_dt.",
            )
        return self


# Hasta cuándo se busca un evento parecido, desde hoy o desde el día pedido si es más adelante.
_SIMILAR_SPAN = timedelta(days=31)

_CHANGE_EVENT = (
    "para cambiar uno de esos, calendar.update_event con su id (si solo cambia la hora, el día "
    "queda como está)"
)
_MAKE_IT_REPEAT = (
    "; un evento suelto no se convierte en uno que se repite: si pidió eso, repetí la misma "
    "llamada para crear la serie y después borrá el suelto con calendar.delete_event"
)
_GOOGLE_EVENTS = (
    "; los que tienen source=google son de Google Calendar y desde acá no se pueden cambiar"
)


class AgentCreateEventTool:
    """Agenda un evento REAL en ``calendar_events`` (Fase E, ADR-021).

    La pasada asíncrona del agente (el modelo del alias agente, por detrás de la
    conversación) llama esta tool para agendar lo conversado. Escribe vía
    ``CalendarEventStore`` (ligado al ``user_id`` real): aislamiento estructural +
    idempotencia (un retry de Celery no duplica el evento; ver
    ``CalendarEventStore.create_event``).

    Antes de crear busca uno parecido (``similar_title``) desde hoy: «pasame la clase de inglés
    a las 19» llegaba acá y quedaba duplicada. Si lo hay, no crea: devuelve
    ``confirmation_required`` con esos eventos (``duplicate_result``). Si es el mismo a la misma
    hora, es ese, con ``created: False``.

    El resultado es un dict serializable (``id`` + campos del evento), NO el ORM:
    el modelo / el caller ven el evento creado sin metadata interna (``user_id`` /
    timestamps no se filtran, mismo contrato que ``CalendarEventOut``).
    """

    name = f"{_NAMESPACE}.create_event"
    namespace = _NAMESPACE
    description = (
        "Agenda un evento en el calendario del usuario. Si no dice cuánto dura, "
        f"dura {DEFAULT_EVENT_DURATION_MIN} minutos, o el día entero si es all_day: "
        "no hace falta preguntarlo."
    )

    def __init__(
        self,
        store: CalendarEventStore,
        *,
        tz: str = APP_TIMEZONE,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        turn: TurnStops | None = None,
    ) -> None:
        self._store = store
        # Huso del usuario: una fecha sin offset de los args es hora local suya.
        self._tz = tz
        self._now = now
        self.turn = turn or TurnStops()

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentCreateEventArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        # Una hora sin offset es del huso del evento si lo trae («los lunes a las 10, hora
        # de Madrid»); si no, del usuario. Un huso inválido lo rechaza el schema.
        event_tz = arguments.get("time_zone")
        tz = event_tz if isinstance(event_tz, str) and event_tz else self._tz
        try:
            validated = _AgentCreateEventArgs.model_validate(arguments, context=tz_context(tz))
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        found = await self._already_there(
            validated, says_duration=arguments.get("duration_min") is not None
        )
        if found is not None:
            return found

        # Construir el ``EventCreate`` de dominio desde los args validados. Reusa el
        # schema canónico (un solo contrato): el store escribe lo mismo que el CRUD HTTP.
        payload = EventCreate(
            title=validated.title,
            start_at=validated.start_at,
            duration_min=validated.duration_min,
            mode=validated.mode,
            all_day=validated.all_day,
            location=validated.location,
            time_zone=validated.time_zone,
            recurrence=validated.recurrence,
        )
        event = _for_model(await self._store.create_event(payload))
        if event.get("created") is False:
            return already_there(event, self.turn)
        self.turn.created.add(event.get("id"))
        return event

    async def _already_there(
        self, args: _AgentCreateEventArgs, *, says_duration: bool
    ) -> dict[str, object] | None:
        """La respuesta si ya está agendado o hay uno parecido; ``None`` si se puede crear."""
        zone = tz_or_app(self._tz)
        start = localize_naive(args.start_at, zone)
        try:
            similar = await _events_like(self._store, args.title, start, self._now(), self._tz)
            if not similar:
                return None
            # Aparte: de una serie, la ventana trae solo sus primeras fechas.
            day = _midnight(start, zone)
            to_dt = day + timedelta(days=1) if args.all_day else start + timedelta(seconds=1)
            at_that_time, _ = await self._store.list_events(
                day if args.all_day else start, to_dt, limit=SCAN_LIMIT, tz=self._tz
            )
        except OverflowError:
            # Un año 1 o 9999: no hay ventana que armar.
            return None
        for row in at_that_time:
            if self._is_same(args, row, start, zone) and not (
                says_duration and args.duration_min != row.get("duration_min")
            ):
                return already_there(_for_model(row), self.turn)
        others = [_for_model(row) for row in similar if row.get("id") not in self.turn.created]
        others = others[:AGENT_LIST_RESULT_LIMIT]
        options = _CHANGE_EVENT
        if any(map(_is_google, others)):
            options += _GOOGLE_EVENTS
        if args.recurrence and not all(map(_is_series, others)):
            options += _MAKE_IT_REPEAT
        return duplicate_result(
            self.turn, self.name, args.title, key="events", similar=others, options=options
        )

    @staticmethod
    def _is_same(
        args: _AgentCreateEventArgs, row: dict[str, object], start: datetime, zone: str
    ) -> bool:
        """El mismo título a la misma hora (o el mismo día, si es de día completo).

        Con otro lugar u otra repetición no es el mismo: puede ser un cambio.
        """
        if row.get("status") == EventStatus.CANCELLED.value:
            return False
        if bool(row.get("all_day")) != args.all_day or not identical_title(
            args.title, str(row.get("title"))
        ):
            return False
        if args.recurrence and args.recurrence != row.get("recurrence"):
            return False
        if args.location and args.location != row.get("location"):
            return False
        row_start = datetime.fromisoformat(str(row["start_at"]))
        if not args.all_day:
            return row_start == start
        # Cada uno con su huso: un día completo guardado en Madrid empieza el día anterior acá.
        row_zone = row.get("time_zone")
        row_day = local_wall(row_start, row_zone if isinstance(row_zone, str) else zone).date()
        return row_day == local_wall(start, args.time_zone or zone).date()


class AgentListEventsTool:
    """Lista eventos REALES del usuario en una ventana de tiempo (Fase E, ADR-021).

    Read-only sobre ``calendar_events`` vía ``CalendarEventStore`` (ligado al
    ``user_id`` real). Devuelve ``{"events": [...]}`` con los eventos serializados
    (sin metadata interna), para que el agente sepa qué ya está agendado antes de
    agendar (evita pisar / duplicar). Una serie va en una fila, con su primera fecha de la
    ventana en ``start_at``. ``note`` avisa si no se revisó todo y si más adelante hay eventos
    que no salieron.
    """

    name = f"{_NAMESPACE}.list_events"
    namespace = _NAMESPACE
    description = "Lista eventos del calendario en una ventana de tiempo."

    def __init__(self, store: CalendarEventStore, *, tz: str = APP_TIMEZONE) -> None:
        self._store = store
        # Huso del usuario: una fecha sin offset de los args es hora local suya.
        self._tz = tz

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentListEventsArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentListEventsArgs.model_validate(arguments, context=tz_context(self._tz))
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        # Cap acotado (``AGENT_LIST_RESULT_LIMIT``): el resultado se inyecta en el context
        # del LLM, así que no se vuelca una ventana de tiempo gigante completa.
        events, cut = await self._store.list_events(
            validated.from_dt, validated.to_dt, limit=AGENT_LIST_RESULT_LIMIT, tz=self._tz
        )
        result: dict[str, object] = {"events": [_for_model(event) for event in events]}
        notes = [_NOT_ALL_CHECKED] if cut else []
        if await self._store.has_more_events(validated.from_dt, validated.to_dt):
            notes.append(_MORE_EVENTS_LATER)
        if notes:
            result["note"] = " ".join(notes)
        return result


# Un tope dejó algo afuera: sin esto, una lista vacía se leía como «no tenés nada».
_NOT_ALL_CHECKED = (
    "No se revisó toda la agenda: puede faltar algo. Si no ves lo que te piden, no digas que no "
    "existe: decile al usuario que no llegaste a revisar todo y que lo mire en la agenda."
)

# Va en el resultado y no en la descripción: solo hace falta después de buscar, y solo si
# quedó algo afuera. Sin esto decía «no tenés ese turno» de uno de la semana siguiente.
_MORE_EVENTS_LATER = (
    "Hay eventos después de esta ventana. Si te piden uno que no está en esta lista, "
    "buscalo hasta un año más adelante antes de decir que no existe."
)

_EVENT_ID_DESCRIPTION = "El id del evento, tal como lo devolvió calendar.list_events."


_SERIES_DAY_CHANGE = (
    "No se cambió nada. De un evento que se repite se puede cambiar la hora, no el día. Para "
    "otro día hay que borrarlo y crearlo de nuevo: ofrecéselo al usuario."
)

_SERIES_OWN_TIMES = (
    "No se cambió nada. Esta serie tiene fechas que se movieron o se borraron, o un final con "
    "hora, y con otra hora esas fechas cambiarían. Para otra hora hay que borrarla y crearla de "
    "nuevo: ofrecéselo al usuario y avisale que, si hay fechas borradas, vuelven a aparecer, y "
    "que las movidas quedan aparte en la agenda."
)

_SERIES_OTHER_ZONE = (
    "No se cambió nada. A un evento que se repite no se le puede cambiar el huso desde el chat."
)


class _AgentUpdateEventArgs(BaseModel):
    """Argumentos de ``calendar.update_event``: el id y lo que cambia (al menos un campo).

    Espejan los campos editables de ``EventPatch`` que tienen sentido desde el chat, con
    las mismas cotas LLM-fed que ``_AgentCreateEventArgs``. Un campo ausente o ``null``
    queda como estaba. ``start_at`` se valida SIN huso: si llega sin offset, ``execute`` le
    pone el del evento (el nuevo ``time_zone``, el guardado o el del usuario), que recién se
    conoce después de leer el evento.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    event_id: UUID = Field(description=_EVENT_ID_DESCRIPTION)
    title: Annotated[str, Field(min_length=1, max_length=200), NO_NUL] | None = None
    start_at: IsoDatetime | None = Field(
        default=None, description="Nuevo inicio, en ISO 8601. Solo si el evento se mueve."
    )
    duration_min: Annotated[int, Field(gt=0, le=43200)] | None = None
    location: Annotated[str, Field(max_length=500), NO_NUL] | None = None
    time_zone: Annotated[str, Field(max_length=64)] | None = None

    @field_validator("time_zone", mode="before")
    @classmethod
    def _check_time_zone_iana(cls, v: object) -> object:
        return _check_iana_time_zone(v)

    @model_validator(mode="after")
    def _check_something_changes(self) -> _AgentUpdateEventArgs:
        if not self.model_dump(exclude={"event_id"}, exclude_none=True):
            raise PydanticCustomError("nothing_to_update", "no vino ningún campo para cambiar.")
        return self


class _AgentDeleteEventArgs(BaseModel):
    """Argumentos de ``calendar.delete_event``: el id y si el usuario ya confirmó."""

    model_config = ConfigDict(strict=False, extra="forbid")

    event_id: UUID = Field(description=_EVENT_ID_DESCRIPTION)
    confirmed: bool = False


def _event_read_only() -> dict[str, object]:
    # Importado de Google Calendar (ADR-041 D4): Ynara no escribe en Google. El modelo le
    # cuenta esto a la persona, así que el mensaje va en rioplatense.
    return tool_error(
        "event_read_only",
        "Ese evento viene de tu Google Calendar y en Ynara es de solo lectura: no lo puedo "
        "mover, editar ni borrar. Si querés cambiarlo, hacelo desde Google Calendar.",
    )


def _midnight(at: datetime, tz: str) -> datetime:
    """El comienzo del día de ``at`` en ese huso."""
    return localize_naive(datetime.combine(local_wall(at, tz), time()), tz)


async def _events_like(
    store: CalendarEventStore, title: str, at: datetime, now: datetime, tz: str
) -> list[dict[str, object]]:
    """Los eventos con un título parecido, desde hoy (o desde ``at``, si es antes) y por un mes."""
    zone = tz_or_app(tz)
    today, day = _midnight(now, zone), _midnight(at, zone)
    rows, _ = await store.list_events(
        min(today, day), max(today, day) + _SIMILAR_SPAN, limit=SCAN_LIMIT, tz=tz
    )
    return [
        row
        for row in rows
        if row.get("status") != EventStatus.CANCELLED.value
        and similar_title(title, str(row.get("title")))
    ]


async def _which_event(
    store: CalendarEventStore,
    turn: TurnStops,
    action: str,
    chosen: dict[str, object],
    now: datetime,
    tz: str,
    *,
    confirmed: bool = True,
) -> dict[str, object] | None:
    """El freno si hay otro evento próximo parecido. Una serie es un solo evento."""
    start = datetime.fromisoformat(str(chosen["start_at"]))
    try:
        rows = await _events_like(store, str(chosen.get("title")), max(now, start), now, tz)
    except OverflowError:
        return None
    others = [
        _for_model(row)
        for row in rows
        if row.get("id") != chosen.get("id")
        and (_is_series(row) or datetime.fromisoformat(str(row["start_at"])) > now)
    ]
    # Una serie, con su próxima fecha y no con la de cuando empezó.
    shown = next((row for row in rows if row.get("id") == chosen.get("id")), chosen)
    return which_one(
        turn,
        action,
        _for_model(shown),
        others[:AGENT_LIST_RESULT_LIMIT],
        key="events",
        confirmed=confirmed,
    )


def _is_google(event: dict[str, object]) -> bool:
    return event.get("source") == EventSource.GOOGLE.value


def _event_not_found() -> dict[str, object]:
    # Ajeno o inexistente: el mismo error, sin oráculo de existencia ajena.
    return tool_error("not_found", "evento no encontrado")


def _is_series(event: dict[str, object]) -> bool:
    return bool(event.get("recurrence"))


def _series_row(event: dict[str, object]) -> dict[str, object]:
    """La fila de una serie sin ``start_at``: es la fecha en que empezó, no la próxima.

    Con esa fecha el modelo, y la tarjeta del chat, dirían «lunes 3 de noviembre» de una
    clase de mañana.
    """
    return {key: value for key, value in _for_model(event).items() if key != "start_at"}


# Una serie entera tiene su propio id: el del evento con estos bits invertidos. Son otros para
# borrar: haber preguntado por un cambio de hora no habilita a borrarla.
_CHANGE_SERIES_BITS = 0x5E121E5E121E5E121E5E121E5E121E5E
_DELETE_SERIES_BITS = 0xDE1E7EDE1E7EDE1E7EDE1E7EDE1E7EDE


def _series_id(event_id: UUID, *, deleting: bool) -> UUID:
    """El id con el que se toca una serie entera (y al revés: aplicado dos veces, vuelve).

    ``calendar.list_events`` da el del evento; el de la serie sale solo de
    ``_whole_series_required``. Así «borrá la clase de mañana» no puede borrarlas todas sin
    pasar por ahí. No es un parámetro del tipo ``whole_series`` porque cualquier cambio en la
    definición de la tool hacía que el modelo, antes de agendar otra cosa, escribiera la
    cuenta de la fecha («hoy es miércoles 25, así que…»; suite ``tool_reply``).
    """
    return UUID(int=event_id.int ^ (_DELETE_SERIES_BITS if deleting else _CHANGE_SERIES_BITS))


async def _find_event(
    store: CalendarEventStore, event_id: UUID, *, deleting: bool
) -> tuple[dict[str, object] | None, UUID, bool]:
    """El evento, su id guardado y si ``event_id`` era el de la serie entera."""
    event = await store.get_event(event_id)
    if event is not None:
        return event, event_id, False
    real_id = _series_id(event_id, deleting=deleting)
    event = await store.get_event(real_id)
    if event is None or not _is_series(event):
        return None, event_id, False
    return event, real_id, True


def _whole_series_required(
    action: str, event: dict[str, object], event_id: UUID, *, deleting: bool
) -> dict[str, object]:
    done, verb = ("borró", "borrar") if deleting else ("cambió", "cambiar")
    series_id = str(_series_id(event_id, deleting=deleting))
    # ``target.id`` queda en el registro del turno: si contesta «sí», el modelo lo tiene.
    return confirmation_required(
        action,
        {**_series_row(event), "id": series_id},
        f"No se {done} nada: este evento se repite y desde el chat solo se puede {verb} en todas "
        "sus fechas, no en una sola. Si no pidió todas, decíselo y preguntale si lo quiere "
        f"{verb} en todas. Si ya las pidió o lo confirmó, volvé a llamar con "
        f"event_id={series_id}" + (" y confirmed=true." if deleting else "."),
    )


# Lo que trae su propia hora en una serie: una excepción o una fecha suelta con hora, o la
# hora en la regla. Con otra hora de inicio dejan de coincidir y cambian las fechas.
_OWN_TIME = re.compile(r"^(?:EXDATE|RDATE)\b.*\dT\d|\bBY(?:HOUR|MINUTE|SECOND)=", re.IGNORECASE)
_UNTIL_WITH_TIME = re.compile(r"\bUNTIL=(\d{8})T", re.IGNORECASE)


def _moved_series_start(event: dict[str, object], requested: datetime) -> datetime | str:
    """El comienzo de la serie con la hora de ``requested``, o por qué no se puede.

    ``requested`` es una de sus fechas a la hora nueva. Se cambia la hora y se conserva el
    día en que empezó: con ``requested`` como comienzo se perderían las fechas anteriores.
    No se puede si cambia el día (lo fija la regla) ni si con esa hora cambiarían las fechas.
    """
    saved_at, saved_lines, saved_tz = (
        event.get(k) for k in ("start_at", "recurrence", "time_zone")
    )
    if not isinstance(saved_at, str) or not isinstance(saved_lines, list):
        return _SERIES_DAY_CHANGE
    lines = [str(line) for line in saved_lines]
    tz = tz_or_app(saved_tz if isinstance(saved_tz, str) else None)
    start = datetime.fromisoformat(saved_at)

    def days(first: datetime, near: date, span: int) -> list[date]:
        midnight = localize_naive(datetime.combine(near, time()), tz)
        until = midnight + timedelta(days=span)
        found = event_starts(first, lines, tz=tz, from_dt=midnight, to_dt=until)
        return [local_wall(at, tz).date() for at in found]

    try:
        wall = local_wall(requested, tz)
        moved = localize_naive(datetime.combine(local_wall(start, tz), wall.time()), tz)
        if not days(start, wall.date(), 1):
            return _SERIES_DAY_CHANGE
        if moved == start:
            return start
        if any(_OWN_TIME.search(line.strip()) for line in lines):
            return _SERIES_OWN_TIMES
        if not days(moved, wall.date(), 1):
            return _SERIES_OWN_TIMES
        for stamp in _UNTIL_WITH_TIME.findall(" ".join(lines)):
            # Un final con hora puede dejar afuera la última fecha, o sumar una.
            eve = datetime.strptime(stamp, "%Y%m%d").date() - timedelta(days=1)
            if days(start, eve, 3) != days(moved, eve, 3):
                return _SERIES_OWN_TIMES
    except (OverflowError, ValueError):
        return _SERIES_DAY_CHANGE
    return moved


class AgentUpdateEventTool:
    """Mueve o edita un evento del usuario vía ``CalendarEventStore.update_event``.

    Devuelve el evento actualizado (mismo shape que ``calendar.create_event``) con
    ``changed``. Un id ajeno o inexistente es ``not_found``: el store filtra por ``user_id``.
    Una serie se cambia entera y solo con su propio id (``_series_id``): con el del evento
    devuelve ``confirmation_required``. Se le puede cambiar la hora, no el día ni el huso. Si hay
    otro evento próximo parecido, la primera llamada no cambia nada (``which_one``).
    """

    name = f"{_NAMESPACE}.update_event"
    namespace = _NAMESPACE
    description = (
        "Mueve o edita un evento del calendario (título, inicio, duración, lugar o huso). "
        "Mandá solo lo que cambia. Los eventos con source=google son de solo lectura: no se "
        "pueden editar."
    )

    def __init__(
        self,
        store: CalendarEventStore,
        *,
        tz: str = APP_TIMEZONE,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        turn: TurnStops | None = None,
    ) -> None:
        self._store = store
        self._tz = tz
        self._now = now
        self.turn = turn or TurnStops()

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentUpdateEventArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentUpdateEventArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current, event_id, whole_series = await _find_event(
            self._store, validated.event_id, deleting=False
        )
        if current is None:
            return _event_not_found()
        if _is_google(current):
            return _event_read_only()

        series = _is_series(current)

        if series and validated.time_zone not in (None, current.get("time_zone")):
            return tool_error("series_not_movable", _SERIES_OTHER_ZONE)

        updates: dict[str, object] = validated.model_dump(exclude={"event_id"}, exclude_none=True)
        requested: datetime | None = None
        if validated.start_at is not None:
            # Misma regla que al crear: una hora sin offset es del huso del evento si lo
            # tiene (el que llega ahora o el guardado); si no, del usuario.
            saved_tz = current.get("time_zone")
            zone = validated.time_zone or (saved_tz if isinstance(saved_tz, str) else None)
            requested = localize_naive(validated.start_at, zone or self._tz)
            updates["start_at"] = requested
            if series:
                moved = _moved_series_start(current, requested)
                if isinstance(moved, str):
                    return tool_error("series_not_movable", moved)
                updates["start_at"] = moved
        # Recién acá: no se pregunta por un cambio que después no se puede hacer.
        if not whole_series:
            stopped = await _which_event(
                self._store, self.turn, self.name, current, self._now(), self._tz
            )
            if stopped is not None:
                return stopped
        if series and not whole_series:
            return _whole_series_required(self.name, current, event_id, deleting=False)
        try:
            updated = await self._store.update_event(event_id, updates)
        except RecurrenceNeedsTimeZoneError:
            return tool_error("invalid_arguments", "un evento que se repite necesita time_zone")
        except EventReadOnlyError:
            return _event_read_only()
        if updated is None:
            return _event_not_found()
        # ``changed``: ``False`` si lo pedido ya era así (no se movió nada).
        changed = updated != current
        if series:
            # La fecha que se pidió, no la de cuando empezó la serie.
            when = {} if requested is None else {"start_at": requested.isoformat()}
            return {**_series_row(updated), **when, "changed": changed}
        return {**_for_model(updated), "changed": changed}


class AgentDeleteEventTool:
    """Borra un evento del usuario vía ``CalendarEventStore.delete_event``.

    Sin ``confirmed=true`` no borra: devuelve ``confirmation_required`` con la fila (mismo
    patrón que ``memory.delete``). Confirmado, devuelve ``{"deleted": <evento>}`` con lo que
    borró, para que el chat lo cuente. Una serie se borra entera y exige además
    su propio id (``_series_id``): «borrá la clase de mañana» no puede borrarlas todas. Si hay
    otro evento próximo parecido, la primera llamada los muestra y no borra (``which_one``).
    """

    name = f"{_NAMESPACE}.delete_event"
    namespace = _NAMESPACE
    description = (
        "Borra un evento del calendario. Requiere confirmed=true solo después de que el "
        "usuario haya confirmado, o si en su mensaje nombró exactamente ese evento. Los "
        "eventos con source=google son de solo lectura: no se pueden borrar."
    )

    def __init__(
        self,
        store: CalendarEventStore,
        *,
        tz: str = APP_TIMEZONE,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        turn: TurnStops | None = None,
    ) -> None:
        self._store = store
        self._tz = tz
        self._now = now
        self.turn = turn or TurnStops()

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentDeleteEventArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentDeleteEventArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current, event_id, whole_series = await _find_event(
            self._store, validated.event_id, deleting=True
        )
        if current is None:
            return _event_not_found()
        if _is_google(current):
            return _event_read_only()
        if not whole_series:
            stopped = await _which_event(
                self._store,
                self.turn,
                self.name,
                current,
                self._now(),
                self._tz,
                confirmed=validated.confirmed,
            )
            if stopped is not None:
                return stopped
        series = _is_series(current)
        if series and not (validated.confirmed and whole_series):
            return _whole_series_required(self.name, current, event_id, deleting=True)
        if not validated.confirmed:
            return confirmation_required(self.name, _for_model(current))
        try:
            deleted = await self._store.delete_event(event_id)
        except EventReadOnlyError:
            return _event_read_only()
        if not deleted:
            return _event_not_found()
        return {"deleted": _series_row(current) if series else _for_model(current)}


def calendar_registry(
    store: CalendarEventStore,
    *,
    tz: str = APP_TIMEZONE,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> ToolRegistry:
    """Registry con las calendar tools REALES ligadas a ``store`` (Fase E, ADR-021).

    Espejo de ``memory_registry(store)``: NO toca ``default_registry()`` (que sigue
    con los stubs no-op del playground observado). Se construye aparte y se combina
    para la pasada asíncrona del agente cuando el modo habilita ``calendar`` en
    ``tools_enabled``.

    ``ToolRegistry`` se importa acá adentro (no a nivel de módulo): ``registry.py``
    importa ESTE módulo para los stubs del ``default_registry()``, así que un import
    top-level cerraría un ciclo. Cuando se llama a ``calendar_registry`` el ciclo ya
    está resuelto (ambos módulos cargados).
    """
    from app.llm.tools.registry import ToolRegistry

    turn = TurnStops()
    return ToolRegistry(
        [
            AgentCreateEventTool(store, tz=tz, now=now, turn=turn),
            AgentListEventsTool(store, tz=tz),
            AgentUpdateEventTool(store, tz=tz, now=now, turn=turn),
            AgentDeleteEventTool(store, tz=tz, now=now, turn=turn),
        ]
    )
