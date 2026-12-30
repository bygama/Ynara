"""Tools del namespace ``task`` (stub playground + Fase D1 real, espejo de calendar).

DOS familias en este módulo, una por superficie (mismo patrón que ``calendar.py``):

1. STUBS sin efecto (``CreateTaskTool`` / ``ListTasksTool``): los del
   ``default_registry()``. Validan args y devuelven ``not_wired``. Los usa el
   **playground observado** (ADR-019 D2: invariante de no-efecto — el operador ve al
   agente decidir tools a CERO efecto). Cambiarlos rompería esa invariante (y su test
   guardián).

2. TOOLS REALES stateful (``AgentCreateTaskTool`` / ``AgentListTasksTool``, Fase D1):
   reciben un ``TaskStore`` ligado a ``(session, user_id)`` y ESCRIBEN/LEEN ``tasks``
   de verdad. Espejan EXACTAMENTE el patrón de las calendar tools reales
   (``AgentCreateEventTool`` etc.): el store viaja por closure de constructor, el
   ``user_id`` NUNCA como argumento (``extra='forbid'`` lo impide). Las consume SOLO la
   **pasada asíncrona del agente** vía ``task_registry(store)``, no el default.

Ambas familias comparten ``name``/``namespace`` (``task.create_task`` /
``task.list_tasks``): el modelo ve el mismo contrato; lo que cambia es si la tool
tiene efecto, decidido por QUÉ registry se arma (default observado vs task real),
igual que calendar.*/memory.*.

Args reales que espejan ``TaskCreate`` (``app/schemas/task.py``): ``title`` (+
``scheduled_at`` / ``duration_min`` opcionales). NO hay invariante entre campos (a
diferencia de Agenda).

El JSON Schema OpenAI de cada tool se deriva del propio modelo Pydantic
(``tool_schema``), así hay una sola fuente de verdad para validación y para lo que ve
el modelo. Los errores de validación vuelven como dict estructurado (``tool_error``),
nunca como excepción.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.constants import APP_TIMEZONE
from app.enums import TaskStatus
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
)
from app.schemas.base import NO_NUL
from app.schemas.task import TaskCreate
from app.services.tasks import TaskStore

if TYPE_CHECKING:
    # Import perezoso en runtime (ver ``task_registry``): ``registry.py`` importa ESTE
    # módulo para los stubs del ``default_registry()``, así que importar
    # ``ToolRegistry`` a nivel de módulo cerraría un ciclo de import. La anotación de
    # tipo se resuelve solo en type-checking (no en runtime).
    from app.llm.tools.registry import ToolRegistry

_NAMESPACE = "task"
_DETAIL = "task backend pendiente"


def _for_model(task: dict[str, object]) -> dict[str, object]:
    """La tarea como la ve el modelo: cuándo se completó y su lugar son de la pantalla."""
    return {key: value for key, value in task.items() if key not in ("completed_at", "position")}


class _CreateTaskArgs(BaseModel):
    """Argumentos de ``task.create_task`` (Pydantic v2 strict).

    Las tool calls llegan como JSON: ``due`` (opcional) se manda como string ISO 8601
    (tipo ``IsoDatetime``, que rechaza epoch numérico); el ``title`` mantiene la
    validación strict del modelo.
    """

    model_config = ConfigDict(strict=True, extra="forbid")

    title: str
    due: IsoDatetime | None = None


class _ListTasksArgs(BaseModel):
    """Argumentos de ``task.list_tasks`` (Pydantic v2 strict).

    No recibe filtros (el stub lista todo); ``extra='forbid'`` rechaza cualquier arg.
    """

    model_config = ConfigDict(strict=True, extra="forbid")


class CreateTaskTool:
    """Crea una tarea/pendiente del usuario.

    TODO: cablear backend real. Por ahora valida los argumentos y devuelve un stub
    estructurado (invariante de no-efecto del playground observado, ADR-019).
    """

    name = f"{_NAMESPACE}.create_task"
    namespace = _NAMESPACE
    description = "Crea una tarea o pendiente del usuario."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_CreateTaskArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _CreateTaskArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


class ListTasksTool:
    """Lista las tareas/pendientes del usuario.

    TODO: cablear backend real. Por ahora valida los argumentos y devuelve un stub
    estructurado (invariante de no-efecto del playground observado, ADR-019).
    """

    name = f"{_NAMESPACE}.list_tasks"
    namespace = _NAMESPACE
    description = "Lista las tareas o pendientes del usuario."

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_ListTasksArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _ListTasksArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))
        return not_wired_result(self.name, validated.model_dump(mode="json"), detail=_DETAIL)


# ===========================================================================
# Tools REALES con efecto (Fase D1) — escriben/leen tasks
# ===========================================================================
#
# Stateful: reciben un ``TaskStore`` ligado a ``(session, user_id)`` por closure de
# constructor (mismo patrón que ``AgentCreateEventTool(store)``). El ``user_id`` NUNCA
# viaja como argumento (el store ya lo tiene; ``extra='forbid'`` lo bloquea). Las
# consume SOLO ``task_registry(store)`` (la pasada async del agente), no
# ``default_registry()`` (que sigue con los stubs no-op del playground).


class _AgentCreateTaskArgs(BaseModel):
    """Argumentos REALES de ``task.create_task`` — espejan ``TaskCreate``.

    Mismo contrato de dominio que el alta de tareas (``app/schemas/task.py``):
    ``title`` no vacío + ``scheduled_at`` (ISO 8601, vía ``IsoDatetime`` que rechaza
    epoch numérico, opcional) + ``duration_min`` entero positivo (opcional).
    ``status`` NO se acepta (lo fija el store en ``pending``).

    ``extra='forbid'``: ``user_id`` (u otro campo) NO puede inyectarse por argumento
    (el store ya está ligado al ``user_id``; pasarlo permitiría crear tareas para otro
    usuario). Un extra desconocido es ``invalid_arguments``.

    ``strict=False`` (MISMO patrón que ``TaskCreate`` / ``ChatHttpRequest``, ver
    ``_WIRE_REQUEST_CONFIG`` en ``app/schemas/task.py``): las tool calls llegan como
    JSON. El epoch numérico en ``scheduled_at`` SIGUE rechazándose porque
    ``IsoDatetime`` usa un ``BeforeValidator`` que exige string ISO / datetime nativo
    (independiente de ``strict``). ``Field(gt=0)`` mantiene ``duration_min`` positivo.

    Cotas superiores LLM-fed (defensa en profundidad, lección de la review de Fase E):
    estos args los llena el modelo del alias agente, así que se ACOTAN para que un
    título de 50KB o una duración absurda no lleguen al store / la DB. ``TaskCreate``
    (el dominio, contrato del front) NO lleva estos caps ("Pydantic gana"); el cap
    vive SOLO en la superficie del agente, que es la no confiable.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    title: Annotated[str, Field(min_length=1, max_length=200), NO_NUL]
    # Sin descripción, el modelo dejaba el día en el título («Entregar el TP (viernes
    # 27/11)») y la tarea quedaba sin fecha. La tarea no tiene un modo de día completo,
    # así que sin hora va a las 09:00, lo que el modelo ya elegía casi siempre. Si es
    # para hoy y las 09:00 ya pasaron, a la próxima hora en punto: un horario pasado
    # deja la tarea fuera de las sugerencias, que solo miran lo que viene.
    scheduled_at: IsoDatetime | None = Field(
        default=None,
        description=(
            "Cuándo es la tarea, en ISO 8601 con offset. Si el usuario dice un día "
            "(«el viernes», «mañana»), va acá y no en el título. Si dice el día sin la "
            "hora: a las 09:00 de ese día, o a la próxima hora en punto si es hoy y ya "
            "pasaron las 09:00. Si no dice cuándo, omití este campo."
        ),
    )
    # 43200 = un mes en minutos (30 días * 24h * 60min): cota razonable para un único
    # bloque de tarea; sigue ``gt=0`` (entero positivo, mismo piso que ``TaskCreate``).
    duration_min: Annotated[int, Field(gt=0, le=43200)] | None = Field(
        default=None,
        description="Cuánto lleva, en minutos. Si el usuario no lo dice, omití este campo.",
    )


class _AgentListTasksArgs(BaseModel):
    """Argumentos REALES de ``task.list_tasks`` (lista todas las tareas del usuario).

    No recibe filtros (el dashboard "Hoy" muestra todas); ``extra='forbid'`` rechaza
    cualquier arg inyectado (incluido ``user_id``).
    """

    model_config = ConfigDict(strict=True, extra="forbid")


# No hay una tool que le cambie la fecha a una tarea, ni una que acepte la prioridad.
_CHANGE_TASK = (
    "para pasar una de esas a otra fecha son dos pasos: repetí la misma llamada, con el "
    "duration_min de la anterior si tiene uno y no pidió otro, y después borrá la anterior con "
    "task.delete_task y su id (si no, quedan las dos); para tachar una, task.complete_task"
)


class AgentCreateTaskTool:
    """Crea una tarea REAL en ``tasks`` (Fase D1).

    La pasada asíncrona del agente (el modelo del alias agente, por detrás de la
    conversación) llama esta tool para anotar los pendientes conversados. Escribe vía
    ``TaskStore`` (ligado al ``user_id`` real): aislamiento estructural + idempotencia
    (un retry de Celery no duplica la tarea; ver ``TaskStore.create_task``).

    Si ya hay una pendiente parecida no crea otra: responde como ``duplicate_result``. Una ya
    hecha no cuenta.

    El resultado es un dict serializable (``id`` + campos de la tarea), NO el ORM: el
    modelo / el caller ven la tarea creada sin metadata interna (``user_id`` /
    timestamps no se filtran, mismo contrato que ``TaskOut``).
    """

    name = f"{_NAMESPACE}.create_task"
    namespace = _NAMESPACE
    description = (
        "Crea una tarea o pendiente del usuario. Si dice para cuándo es, va en "
        "scheduled_at, no en el título."
    )

    def __init__(self, store: TaskStore, *, tz: str = APP_TIMEZONE) -> None:
        self._store = store
        # Huso del usuario: una fecha sin offset de los args es hora local suya.
        self._tz = tz
        self.turn = TurnStops()

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentCreateTaskArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentCreateTaskArgs.model_validate(arguments, context=tz_context(self._tz))
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        # Construir el ``TaskCreate`` de dominio desde los args validados. Reusa el
        # schema canónico (un solo contrato): el store escribe lo mismo que el CRUD HTTP.
        payload = TaskCreate(
            title=validated.title,
            scheduled_at=validated.scheduled_at,
            duration_min=validated.duration_min,
        )
        found = await self._already_there(validated)
        if found is not None:
            return found
        task = _for_model(await self._store.create_task(payload))
        if task.get("created") is False:
            return already_there(task, self.turn)
        self.turn.created.add(task.get("id"))
        return task

    async def _already_there(self, args: _AgentCreateTaskArgs) -> dict[str, object] | None:
        """La respuesta si ya está anotada o hay una parecida; ``None`` si se puede crear."""
        similar = [
            _for_model(row)
            for row in await self._store.list_tasks(limit=SCAN_LIMIT)
            if row.get("status") == TaskStatus.PENDING.value
            and similar_title(args.title, str(row.get("title")))
        ]
        same = next((row for row in similar if _is_same_task(args, row)), None)
        if same is not None:
            return already_there(same, self.turn)
        others = [row for row in similar if row.get("id") not in self.turn.created]
        return duplicate_result(
            self.turn,
            self.name,
            args.title,
            key="tasks",
            similar=others[:AGENT_LIST_RESULT_LIMIT],
            options=_CHANGE_TASK,
        )


def _is_same_task(args: _AgentCreateTaskArgs, row: dict[str, object]) -> bool:
    """El mismo título y la misma fecha, o las dos sin fecha. Otra duración puede ser un cambio."""
    saved = row.get("scheduled_at")
    at = datetime.fromisoformat(saved) if isinstance(saved, str) else None
    return (
        identical_title(args.title, str(row.get("title")))
        and at == args.scheduled_at
        and args.duration_min in (None, row.get("duration_min"))
    )


class AgentListTasksTool:
    """Lista las tareas REALES del usuario (Fase D1).

    Read-only sobre ``tasks`` vía ``TaskStore`` (ligado al ``user_id`` real). Devuelve
    ``{"tasks": [...]}`` con las tareas serializadas (sin metadata interna), para que
    el agente sepa qué pendientes ya existen antes de crear (evita duplicar).
    """

    name = f"{_NAMESPACE}.list_tasks"
    namespace = _NAMESPACE
    description = "Lista las tareas o pendientes del usuario."

    def __init__(self, store: TaskStore) -> None:
        self._store = store

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentListTasksArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            _AgentListTasksArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        # Cap acotado (``AGENT_LIST_RESULT_LIMIT``): el resultado se inyecta en el context
        # del LLM, así que no se vuelcan miles de tareas en un solo turno.
        tasks = await self._store.list_tasks(limit=AGENT_LIST_RESULT_LIMIT)
        return {"tasks": [_for_model(task) for task in tasks]}


class _AgentCompleteTaskArgs(BaseModel):
    """Argumentos de ``task.complete_task``: el id y el estado que tiene que quedar.

    ``status`` es obligatorio y absoluto (``done`` o ``pending``), no un toggle: el modelo
    no puede reabrir una tarea hecha creyendo que la tacha.
    """

    model_config = ConfigDict(strict=False, extra="forbid")

    task_id: UUID = Field(description="El id de la tarea, tal como lo devolvió task.list_tasks.")
    status: TaskStatus = Field(
        description="Cómo tiene que quedar: «done» para tacharla, «pending» para reabrirla."
    )


class AgentCompleteTaskTool:
    """Tacha o reabre una tarea vía ``TaskStore.set_status``.

    Devuelve la tarea con ``changed``: ``False`` si ya estaba en ese estado (no hubo nada
    que hacer). Un id ajeno o inexistente es ``not_found``.
    """

    name = f"{_NAMESPACE}.complete_task"
    namespace = _NAMESPACE
    description = (
        "Marca una tarea como hecha (status «done») o la reabre (status «pending»). "
        "Mandá siempre el estado que tiene que quedar."
    )

    def __init__(self, store: TaskStore) -> None:
        self._store = store

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentCompleteTaskArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentCompleteTaskArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current = await self._store.get_task(validated.task_id)
        updated = (
            None
            if current is None
            else await self._store.set_status(validated.task_id, validated.status)
        )
        if current is None or updated is None:
            # Ajena o inexistente: el mismo error, sin oráculo de existencia ajena.
            return tool_error("not_found", "tarea no encontrada")
        return {**_for_model(updated), "changed": current["status"] != updated["status"]}


class _AgentDeleteTaskArgs(BaseModel):
    """Argumentos de ``task.delete_task``: el id y si el usuario ya confirmó."""

    model_config = ConfigDict(strict=False, extra="forbid")

    task_id: UUID = Field(description="El id de la tarea, tal como lo devolvió task.list_tasks.")
    confirmed: bool = False


class AgentDeleteTaskTool:
    """Borra una tarea del usuario vía ``TaskStore.delete_task``.

    Sin ``confirmed=true`` no borra: devuelve ``confirmation_required`` con la fila (mismo
    patrón que ``calendar.delete_event`` y ``memory.delete``). Confirmado, devuelve
    ``{"deleted": <tarea>}`` con lo que borró, para que el chat lo cuente y el registro de
    acciones lo guarde como baja. Un id ajeno o inexistente es ``not_found``.
    """

    name = f"{_NAMESPACE}.delete_task"
    namespace = _NAMESPACE
    description = (
        "Borra una tarea. Requiere confirmed=true solo después de que el usuario haya "
        "confirmado, o si en su mensaje nombró exactamente esa tarea. Para tacharla, "
        "usá task.complete_task."
    )

    def __init__(self, store: TaskStore) -> None:
        self._store = store

    @property
    def parameters(self) -> dict[str, object]:
        return tool_schema(_AgentDeleteTaskArgs)

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        try:
            validated = _AgentDeleteTaskArgs.model_validate(arguments)
        except ValidationError as exc:
            return tool_error("invalid_arguments", first_validation_error(exc))

        current = await self._store.get_task(validated.task_id)
        if current is None:
            return tool_error("not_found", "tarea no encontrada")
        if not validated.confirmed:
            return confirmation_required(self.name, _for_model(current))
        if not await self._store.delete_task(validated.task_id):
            return tool_error("not_found", "tarea no encontrada")
        return {"deleted": _for_model(current)}


def task_registry(store: TaskStore, *, tz: str = APP_TIMEZONE) -> ToolRegistry:
    """Registry con las task tools REALES ligadas a ``store`` (Fase D1).

    Espejo de ``calendar_registry(store)`` / ``memory_registry(store)``: NO toca
    ``default_registry()`` (que sigue con los stubs no-op del playground observado). Se
    construye aparte y se combina para la pasada asíncrona del agente cuando el modo
    habilita ``task`` en ``tools_enabled``.

    ``ToolRegistry`` se importa acá adentro (no a nivel de módulo): ``registry.py``
    importa ESTE módulo para los stubs del ``default_registry()``, así que un import
    top-level cerraría un ciclo. Cuando se llama a ``task_registry`` el ciclo ya está
    resuelto (ambos módulos cargados).
    """
    from app.llm.tools.registry import ToolRegistry

    return ToolRegistry(
        [
            AgentCreateTaskTool(store, tz=tz),
            AgentListTasksTool(store),
            AgentCompleteTaskTool(store),
            AgentDeleteTaskTool(store),
        ]
    )
