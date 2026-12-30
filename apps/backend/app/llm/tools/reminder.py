"""Tools del namespace ``reminder`` (stub playground + real, espejo de calendar/task).

DOS familias en este módulo, una por superficie (mismo patrón que ``calendar.py`` /
``task.py``):

1. STUBS sin efecto (``SetReminderTool`` / ``ListRemindersTool``): los del
   ``default_registry()``. Validan args y devuelven ``not_wired``. Los usa el
   **playground observado** (ADR-019 D2: invariante de no-efecto). Se mantienen tal cual:
   cambiarlos rompería esa invariante (y su test guardián).

2. TOOLS REALES stateful (``AgentSetReminderTool`` / ``AgentListRemindersTool``): reciben
   un ``ReminderStore`` ligado a ``(session, user_id)`` y ESCRIBEN/LEEN ``reminders`` de
   verdad. Espejan EXACTAMENTE el patrón de ``AgentCreateEventTool`` / ``AgentCreateTaskTool``:
   el store viaja por closure de constructor, el ``user_id`` NUNCA como argumento
   (``extra='forbid'`` lo impide). Las consume el chat de producción vía
   ``build_chat_tool_registry`` (a través de ``_AGENT_TOOL_BUILDERS``) y la pasada async
   del agente vía ``reminder_registry(store)``.

Ambas familias comparten ``name``/``namespace`` (``reminder.set`` / ``reminder.list``):
el modelo ve el mismo contrato; lo que cambia es si la tool tiene efecto, decidido por
QUÉ registry se arma.

Naming unificado en singular ``reminder`` (alineado con ``calendar``/``task`` y
``docs/TOOLS.md``): el namespace de habilitación por modo, el prefijo de los ``name`` y
este módulo son todos singulares.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from pydantic_core import PydanticCustomError

from app.core.constants import APP_TIMEZONE
from app.core.recurrence import local_wall, next_occurrence
from app.core.timezones import tz_or_app
from app.enums import ReminderStatus
from app.llm.tools.base import (
    AGENT_LIST_RESULT_LIMIT,
    IsoDatetime,
    confirmation_required,
    first_validation_error,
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
from app.schemas.reminder import RecurrenceRule, ReminderCreate
from app.services.reminders import RecurrenceEndedError

if TYPE_CHECKING:
    # Import perezoso en runtime (ver ``reminder_registry``): ``registry.py`` importa ESTE
    # módulo para los stubs del ``default_registry()``, así que importar ``ToolRegistry`` a
    # nivel de módulo cerraría un ciclo de import. La anotación de tipo se resuelve solo en
    # type-checking (no en runtime).
    from app.llm.tools.registry import ToolRegistry
    from app.services.reminders import ReminderStore

_NAMESPACE = "reminder"
_DETAIL = "reminder backend pendiente"


class _SetReminderArgs(BaseModel):
    """Argumentos de ``reminder.set`` (Pydantic v2 strict).

    Las tool calls llegan como JSON: ``when`` se manda como string ISO 8601 (tipo
    ``IsoDatetime``, que rechaza epoch numerico); ``text`` mantiene la validacion strict.
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    text: str
    when: IsoDatetime


class _ListRemindersArgs(BaseModel):
    """Argumentos de ``reminder.list`` (Pydantic v2 strict).

    Ventana opcional: sin argumentos lista todos los recordatorios activos. ``from_dt`` /
    ``to_dt`` aceptan strings ISO 8601 (ver ``_SetReminderArgs``).
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    from_dt: IsoDatetime | None = None
    to_dt: IsoDatetime | None = None


class SetReminderTool:
    """Crea un recordatorio.

    STUB del playground observado (ADR-019): valida los argumentos y devuelve un stub
    estructurado. La tool REAL (con efecto) es ``AgentSetReminderTool``.
    """

    name = "reminder.set"
    namespace = _NAMESPACE
    description = "Crea un recordatorio para una fecha y hora."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_SetReminderArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _SetReminderArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


class ListRemindersTool:
    """Lista los recordatorios del usuario.

    STUB del playground observado (ADR-019): valida los argumentos y devuelve un stub
    estructurado. La tool REAL (con efecto) es ``AgentListRemindersTool``.
    """

    name = "reminder.list"
    namespace = _NAMESPACE
    description = "Lista los recordatorios del usuario."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_ListRemindersArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _ListRemindersArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


# ===========================================================================
# Tools REALES con efecto — escriben/leen reminders
# ===========================================================================
#
# Stateful: reciben un ``ReminderStore`` ligado a ``(session, user_id)`` por closure de
# constructor (mismo patrón que ``AgentCreateEventTool(store)``). El ``user_id`` NUNCA
# viaja como argumento (``extra='forbid'`` lo bloquea). Las consume ``reminder_registry``.


_RECURRENCE_DESCRIPTION = (
    "Solo si se repite: una RRULE. Todos los días, RRULE:FREQ=DAILY; de lunes a viernes, "
    "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR; cada mes el día 5, RRULE:FREQ=MONTHLY;BYMONTHDAY=5. "
    "Con fecha de fin, sumá ;UNTIL=AAAAMMDD. Sin COUNT, y nada más seguido que una vez por día: "
    "para dos horarios del mismo día, creá dos recordatorios."
)
_RECURRENCE_ENDED = "recurrence no tiene ninguna fecha desde when"


class _AgentSetReminderArgs(BaseModel):
    """Argumentos REALES de ``reminder.set``.

    Mismo contrato de la tool (``{text, when}``) que el stub, pero con cotas LLM-fed
    (defensa en profundidad, igual que calendar/task): ``text`` no vacío y ≤ 200, ``when``
    ISO 8601 (vía ``IsoDatetime`` que rechaza epoch numérico).

    ``strict=False`` (MISMO patrón que ``AgentCreateTaskArgs`` / ``ReminderCreate``): las
    tool calls llegan como JSON. El epoch numérico en ``when`` SIGUE rechazándose porque
    ``IsoDatetime`` usa un ``BeforeValidator`` (independiente de ``strict``).
    ``extra='forbid'``: ``user_id`` (u otro campo) NO puede inyectarse por argumento.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    text: Annotated[str, Field(min_length=1, max_length=200), NO_NUL]
    when: IsoDatetime = Field(
        description="Cuándo avisar. Si se repite, la primera vez (da la hora de todas)."
    )
    recurrence: RecurrenceRule | None = Field(default=None, description=_RECURRENCE_DESCRIPTION)


class _AgentListRemindersArgs(BaseModel):
    """Argumentos REALES de ``reminder.list`` (ventana OPCIONAL ``[from_dt, to_dt)``).

    La ventana es opcional: sin argumentos lista TODOS los recordatorios activos del
    usuario (``list_all``); con ventana, solo los que vencen en ``[from_dt, to_dt)``
    (``list_window``). Reglas (estos args los llena el LLM, así que se validan acá en vez
    de delegar al store una consulta sin sentido):

    - Si NINGUNO viene → válido (lista todos).
    - Si UNO viene, el OTRO también debe venir (una ventana parcial no tiene sentido).
    - Con ambos, la ventana debe ser no vacía: ``from_dt < to_dt``.
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    from_dt: IsoDatetime | None = None
    to_dt: IsoDatetime | None = None

    @model_validator(mode="after")
    def _check_window(self) -> _AgentListRemindersArgs:
        # ``PydanticCustomError`` (no ``ValueError`` pelado): el ``execute`` atrapa el
        # ``ValidationError`` y lo pasa por ``first_validation_error`` (que solo usa
        # ``loc``/``type``, nunca el valor — regla #4). Mismo patrón que el de calendar.
        if (self.from_dt is None) != (self.to_dt is None):
            raise PydanticCustomError(
                "incomplete_window",
                "from_dt y to_dt deben venir juntos (o ninguno).",
            )
        if self.from_dt is not None and self.to_dt is not None and self.from_dt >= self.to_dt:
            raise PydanticCustomError(
                "from_dt_after_to_dt",
                "from_dt debe ser anterior a to_dt.",
            )
        return self


# Lo que el modelo sabe del aviso (ADR-042): llega solo si la persona prendió los avisos en
# «Vos» en ese dispositivo, y el modelo no lo sabe. No puede prometerlo.
_SET_REMINDER_DESCRIPTION = (
    "Crea un recordatorio para una fecha y hora futura; con recurrence, se repite. Queda en "
    "Hoy; el aviso llega solo si la persona tiene los avisos prendidos en este "
    "dispositivo (en «Vos»), y eso no lo sabés: no prometas que le va a llegar."
)


_CHANGE_REMINDER = (
    "para cambiar uno de esos, reminder.update con su id (si solo cambia la hora, el día queda "
    "como está)"
)


async def _pending_like(store: ReminderStore, text: str, now: datetime) -> list[dict[str, object]]:
    """Los pendientes con un texto parecido. Uno vencido, ya hecho o cancelado no cuenta."""
    rows = await store.list_all(limit=SCAN_LIMIT, offset=0, past_occurrences=False)
    return [
        row
        for row in rows
        if row.get("status") == ReminderStatus.PENDING.value
        and (row.get("recurrence") or datetime.fromisoformat(str(row["remind_at"])) > now)
        and similar_title(text, str(row.get("text")))
    ]


async def _which_reminder(
    store: ReminderStore,
    turn: TurnStops,
    action: str,
    chosen: dict[str, object],
    now: datetime,
    *,
    confirmed: bool = True,
) -> dict[str, object] | None:
    """El freno si hay otro pendiente parecido que no sea de la misma serie."""
    series = {chosen.get("id"), chosen.get("series_id")} - {None}
    others = [
        row
        for row in await _pending_like(store, str(chosen.get("text")), now)
        if not series & {row.get("id"), row.get("series_id")}
    ]
    return which_one(
        turn,
        action,
        chosen,
        others[:AGENT_LIST_RESULT_LIMIT],
        key="reminders",
        confirmed=confirmed,
    )


class AgentSetReminderTool:
    """Crea un recordatorio REAL en ``reminders``.

    Escribe vía ``ReminderStore`` (ligado al ``user_id`` real): aislamiento estructural +
    idempotencia (un retry no duplica el aviso; ver ``ReminderStore.create_reminder``). El
    resultado es un dict serializable (``id`` + campos del recordatorio), NO el ORM.

    Si ya hay uno pendiente parecido no crea otro: responde como ``duplicate_result``. Uno ya
    enviado, hecho o cancelado no cuenta.

    La hora tiene que ser futura, igual que en ``reminder.update``: una pasada dejaría el
    recordatorio vencido y el despacho lo daría por enviado en el minuto siguiente. ``now``
    se inyecta en los tests y en los evals.
    """

    name = "reminder.set"
    namespace = _NAMESPACE
    description = _SET_REMINDER_DESCRIPTION

    def __init__(
        self,
        store: ReminderStore,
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
        return tool_schema(_AgentSetReminderArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentSetReminderArgs.model_validate(
                arguments, context=tz_context(self._tz)
            )
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        # Uno que se repite puede empezar en una hora ya pasada: el store lo corre a la próxima
        # («todos los días a las 9», pedido a las 15).
        if validated.when.tzinfo is None or (
            validated.recurrence is None and validated.when <= self._now()
        ):
            return tool_error("invalid_arguments", "when tiene que ser una hora futura")

        # ``when`` (contrato de la tool) mapea a ``remind_at`` (columna). Reusa el schema
        # de dominio ``ReminderCreate`` (un solo contrato): el store escribe lo mismo que
        # el CRUD HTTP.
        payload = ReminderCreate(
            text=validated.text, remind_at=validated.when, recurrence=validated.recurrence
        )
        found = await self._already_there(validated)
        if found is not None:
            return found
        try:
            reminder = await self._store.create_reminder(payload)
        except RecurrenceEndedError:
            return tool_error("invalid_arguments", _RECURRENCE_ENDED)
        if reminder.get("created") is False:
            return already_there(reminder, self.turn)
        self.turn.created.add(reminder.get("id"))
        return reminder

    async def _already_there(self, args: _AgentSetReminderArgs) -> dict[str, object] | None:
        """La respuesta si ya está puesto o hay uno parecido; ``None`` si se puede crear."""
        now = self._now()
        similar = await _pending_like(self._store, args.text, now)
        if not similar:
            return None
        same = await self._same(args, now)
        if same is not None:
            return already_there(same, self.turn)
        others = [row for row in similar if row.get("id") not in self.turn.created]
        return duplicate_result(
            self.turn,
            self.name,
            args.text,
            key="reminders",
            similar=others[:AGENT_LIST_RESULT_LIMIT],
            options=_CHANGE_REMINDER,
        )

    async def _same(self, args: _AgentSetReminderArgs, now: datetime) -> dict[str, object] | None:
        """El que ya avisa eso a esa hora, también si es una fecha de uno que se repite."""
        try:
            at: datetime | None = args.when
            if args.recurrence is not None:
                # Como el store: arranca en la primera fecha futura de la regla.
                zone = tz_or_app(self._tz)
                wall = local_wall(args.when, zone)
                after = max(args.when, now)
                at = next_occurrence(args.recurrence, wall, tz=zone, after=after, inclusive=True)
            if at is None:
                return None
            rows = await self._store.list_window(at, at + timedelta(seconds=1), limit=SCAN_LIMIT)
        except OverflowError:
            return None
        for row in rows:
            if args.recurrence in (None, row.get("recurrence")) and identical_title(
                args.text, str(row.get("text"))
            ):
                return row
        return None


# Con uno puesto para mañana, «pasámelo a las 22» a veces lo traía a hoy. Va con la lista y no
# en el prompt ni en las descripciones: ahí hacía que el modelo escribiera la cuenta de la
# fecha antes de agendar (suite ``tool_reply``), también en pedidos que no son de esto.
_KEEP_THE_DAY = "Si te piden cambiar solo la hora de uno, dejale el día que ya tiene."


class AgentListRemindersTool:
    """Lista recordatorios REALES del usuario (todos los activos, o en una ventana).

    Read-only sobre ``reminders`` vía ``ReminderStore`` (ligado al ``user_id`` real).
    Devuelve ``{"reminders": [...]}`` (serializados, sin metadata interna) y, si hay alguno,
    ``note`` con cómo cambiarles la hora. La ventana
    ``[from_dt, to_dt)`` es OPCIONAL: sin ella lista los activos del usuario.
    """

    name = "reminder.list"
    namespace = _NAMESPACE
    description = (
        "Lista los recordatorios del usuario. Sin argumentos devuelve todos; con la "
        "ventana opcional from_dt/to_dt (ISO 8601, ambos o ninguno) solo los pendientes "
        "que vencen en ese rango."
    )

    def __init__(self, store: ReminderStore, *, tz: str = APP_TIMEZONE) -> None:
        self._store = store
        # Huso del usuario: una fecha sin offset de los args es hora local suya.
        self._tz = tz

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentListRemindersArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentListRemindersArgs.model_validate(
                arguments, context=tz_context(self._tz)
            )
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        # Cap acotado (``AGENT_LIST_RESULT_LIMIT``) en ambas ramas: el resultado se inyecta
        # en el context del LLM, así que nunca se vuelca la cola completa del usuario. Sin
        # ventana → todos los activos (``list_all``); con ventana → solo el rango.
        if validated.from_dt is None:
            reminders = await self._store.list_all(
                limit=AGENT_LIST_RESULT_LIMIT, offset=0, past_occurrences=False
            )
        else:
            reminders = await self._store.list_window(
                validated.from_dt, validated.to_dt, limit=AGENT_LIST_RESULT_LIMIT
            )
        return {"reminders": reminders, "note": _KEEP_THE_DAY} if reminders else {"reminders": []}


_REMINDER_ID_DESCRIPTION = "El id del recordatorio, tal como lo devolvió reminder.list."


class _AgentUpdateReminderArgs(BaseModel):
    """Argumentos de ``reminder.update``: el id y lo que cambia (al menos uno).

    Mismas cotas LLM-fed que ``_AgentSetReminderArgs``; un campo ausente o ``null`` queda
    como estaba.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    reminder_id: UUID = Field(description=_REMINDER_ID_DESCRIPTION)
    text: Annotated[str, Field(min_length=1, max_length=200), NO_NUL] | None = None
    when: IsoDatetime | None = None
    recurrence: RecurrenceRule | None = Field(default=None, description=_RECURRENCE_DESCRIPTION)
    stop_repeating: bool = Field(
        default=False,
        description="true: deja de repetirse después de la próxima vez. Para que no avise "
        "más, usá reminder.cancel.",
    )

    @model_validator(mode="after")
    def _check_something_changes(self) -> _AgentUpdateReminderArgs:
        if self.stop_repeating and self.recurrence is not None:
            raise PydanticCustomError(
                "contradictory_recurrence", "recurrence y stop_repeating no van juntos."
            )
        if (
            self.text is None
            and self.when is None
            and self.recurrence is None
            and not self.stop_repeating
        ):
            raise PydanticCustomError("nothing_to_update", "no vino ningún campo para cambiar.")
        return self


class _AgentCancelReminderArgs(BaseModel):
    """Argumentos de ``reminder.cancel``: el id y si el usuario ya confirmó."""

    model_config = ConfigDict(strict=False, extra="forbid")

    reminder_id: UUID = Field(description=_REMINDER_ID_DESCRIPTION)
    confirmed: bool = False


def _reminder_not_found() -> dict[str, object]:
    # Ajeno o inexistente: el mismo error, sin oráculo de existencia ajena.
    return tool_error("not_found", "recordatorio no encontrado")


class AgentUpdateReminderTool:
    """Cambia la hora o el texto de un recordatorio vía ``ReminderStore.update_reminder``.

    La hora tiene que ser futura (``now`` inyectable para los tests). Solo si la hora cambia
    de verdad el aviso vuelve a ``pending``: uno ya enviado o cancelado se dispara a la hora
    nueva, y reenviar la misma hora no lo vuelve a disparar (el ``PATCH`` REST lo impide con
    ``ReminderPatch._reject_sent_status``). Devuelve el recordatorio con ``changed``. Si hay otro
    pendiente parecido, la primera llamada no cambia nada (``which_one``).
    """

    name = "reminder.update"
    namespace = _NAMESPACE
    description = (
        "Cambia la hora, el texto o la repetición de un recordatorio. Mandá solo lo que cambia. "
        "En uno que se repite, vale para todas las veces que faltan."
    )

    def __init__(
        self,
        store: ReminderStore,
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
        return tool_schema(_AgentUpdateReminderArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentUpdateReminderArgs.model_validate(
                arguments, context=tz_context(self._tz)
            )
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current = await self._store.get_reminder(validated.reminder_id)
        if current is None:
            return _reminder_not_found()
        rule = None if validated.stop_repeating else validated.recurrence
        repeats = not validated.stop_repeating and bool(rule or current.get("recurrence"))
        when = validated.when
        if when is not None and (when.tzinfo is None or (not repeats and when <= self._now())):
            # Una hora pasada (o sin huso resoluble) dejaría el aviso vencido: el scheduler
            # lo dispararía en el próximo minuto. Si se repite, el store va a la próxima.
            return tool_error("invalid_arguments", "when tiene que ser una hora futura")
        updates: dict[str, object] = {}
        if validated.text is not None and validated.text != current.get("text"):
            updates["text"] = validated.text
        saved_at = current.get("remind_at")
        if when is not None and (
            not isinstance(saved_at, str) or datetime.fromisoformat(saved_at) != when
        ):
            updates["remind_at"] = when
            updates["status"] = ReminderStatus.PENDING
        if (validated.stop_repeating or rule is not None) and rule != current.get("recurrence"):
            updates["recurrence"] = rule
        if not updates:
            return {**current, "changed": False}
        stopped = await _which_reminder(self._store, self.turn, self.name, current, self._now())
        if stopped is not None:
            return stopped
        try:
            updated = await self._store.update_reminder(validated.reminder_id, updates)
        except RecurrenceEndedError:
            return tool_error("invalid_arguments", _RECURRENCE_ENDED)
        if updated is None:
            return _reminder_not_found()
        return {**updated, "changed": True}


class AgentCancelReminderTool:
    """Cancela (borra) un recordatorio vía ``ReminderStore.delete_reminder``.

    Sin ``confirmed=true`` no borra: devuelve ``confirmation_required`` con la fila (mismo
    patrón que ``memory.delete``). Confirmado, devuelve ``{"deleted": <recordatorio>}`` con
    lo que borró, para que el chat lo cuente. Si hay otro pendiente parecido, la primera llamada
    los muestra y no borra, aunque venga confirmada (``which_one``).
    """

    name = "reminder.cancel"
    namespace = _NAMESPACE
    description = (
        "Cancela un recordatorio: lo borra (si se repite, con todas sus fechas). Requiere "
        "confirmed=true solo después de que el usuario haya confirmado, o si en su "
        "mensaje nombró exactamente ese recordatorio."
    )

    def __init__(
        self,
        store: ReminderStore,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        turn: TurnStops | None = None,
    ) -> None:
        self._store = store
        self._now = now
        self.turn = turn or TurnStops()

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentCancelReminderArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentCancelReminderArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current = await self._store.get_reminder(validated.reminder_id)
        if current is None:
            return _reminder_not_found()
        stopped = await _which_reminder(
            self._store,
            self.turn,
            self.name,
            current,
            self._now(),
            confirmed=validated.confirmed,
        )
        if stopped is not None:
            return stopped
        if not validated.confirmed:
            return confirmation_required(self.name, current)
        if not await self._store.delete_reminder(validated.reminder_id):
            return _reminder_not_found()
        return {"deleted": current}


def reminder_registry(
    store: ReminderStore,
    *,
    tz: str = APP_TIMEZONE,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> ToolRegistry:
    """Registry con las reminder tools REALES ligadas a ``store``.

    Espejo de ``calendar_registry(store)`` / ``task_registry(store)``: NO toca
    ``default_registry()`` (que sigue con los stubs no-op del playground observado). Lo
    consumen el chat de producción (vía ``_AGENT_TOOL_BUILDERS``) y la pasada async del
    agente.

    ``ToolRegistry`` se importa acá adentro (no a nivel de módulo): ``registry.py`` importa
    ESTE módulo para los stubs del ``default_registry()``, así que un import top-level
    cerraría un ciclo. Cuando se llama a ``reminder_registry`` el ciclo ya está resuelto.

    ``now`` (el reloj con que ``set`` y ``update`` exigen una hora futura) se inyecta en los
    tests y en los evals, que corren con la fecha fija de cada caso.
    """
    from app.llm.tools.registry import ToolRegistry

    turn = TurnStops()
    return ToolRegistry(
        [
            AgentSetReminderTool(store, tz=tz, now=now, turn=turn),
            AgentListRemindersTool(store, tz=tz),
            AgentUpdateReminderTool(store, tz=tz, now=now, turn=turn),
            AgentCancelReminderTool(store, now=now, turn=turn),
        ]
    )
