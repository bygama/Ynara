"""Schemas Pydantic del dominio de tarea/prioridad del día (``Task``).

Espejan el contrato de ``packages/shared-schemas/src/today.ts`` ("Pydantic gana,
Zod sigue"): mismos campos snake_case, mismas validaciones. ``TaskOut`` es el
``Task`` del wire — **no** filtra ``user_id`` / ``created_at`` / ``updated_at``
(igual que ``CalendarEventOut``): el front no los necesita y el contrato del front
no los declara.

A diferencia de Agenda, NO hay invariante recurrence/time_zone (el modelo de tareas
es más simple): ``scheduled_at`` y ``duration_min`` son nullable y no se condicionan
entre sí. ``mode`` (nullable) tinta la tarea y ``priority`` (``normal`` / ``alta``)
marca lo importante. ``TaskPatch`` es parcial: ``status``, ``title``, ``scheduled_at``,
``mode`` y ``priority`` (``{"status": ...}`` solo sigue siendo el toggle del check).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError

from app.enums import Mode, TaskPriority, TaskStatus
from app.schemas.base import NO_NUL, YnaraBaseModel

# Mirror de las validaciones de ``today.ts``: ``title`` no vacío
# (``z.string().min(1)``) y ``duration_min`` entero positivo
# (``z.number().int().positive()``), pero NULLABLE en el modelo de tareas.
_Title = Annotated[str, Field(min_length=1)]
_DurationMin = Annotated[int, Field(gt=0)]

# Topes de lo que ENTRA por el wire (``POST`` / ``PATCH`` y la tool del agente, que ya
# capa igual en ``app/llm/tools/task.py``): 200 caracteres de título y hasta 30 días de
# duración. ``TaskOut`` no los repite: una fila vieja más larga se sigue pudiendo leer.
_TITLE_MAX = 200
_DURATION_MAX_MIN = 43200
_TitleIn = Annotated[str, Field(min_length=1, max_length=_TITLE_MAX), NO_NUL]
_DurationMinIn = Annotated[int, Field(gt=0, le=_DURATION_MAX_MIN)]

# Los bodies de request reciben tipos del wire como strings JSON (``status``
# str->enum, ``scheduled_at`` str->datetime) y FastAPI valida el ``dict`` ya
# parseado. Bajo el ``strict=True`` heredado de ``YnaraBaseModel`` eso se rechaza
# (un ``str`` no es instancia de ``datetime``/``TaskStatus``), así que los schemas
# de request override-an ``strict=False`` a nivel modelo —MISMO patrón que
# ``EventCreate`` / ``ChatHttpRequest``— manteniendo constraints + ``extra='forbid'``.
# ``TaskOut`` (respuesta) hereda strict: ``TaskStore._to_result`` lo construye desde el
# ORM (tipos reales, strict OK). El router HTTP, en cambio, lo re-hidrata desde el dict
# JSON-safe que devuelve el store (id/status/scheduled_at como str, porque el mismo store
# alimenta el tool loop del agente): ese único caso re-valida con ``strict=False`` (ver
# ``app/api/v1/tasks.py``); el round-trip es lossless porque el dict ya es un ``TaskOut``.
_WIRE_REQUEST_CONFIG = ConfigDict(
    strict=False,
    from_attributes=True,
    populate_by_name=True,
    extra="forbid",
)


class TaskOut(YnaraBaseModel):
    """La tarea serializada para el wire (el ``Task`` del front).

    Mirror del modelo MENOS ``user_id`` / ``created_at`` / ``updated_at`` (no
    viajan: el contrato del front no los declara). ``scheduled_at`` /
    ``duration_min`` son nullable (una prioridad puede no tener horario). ``mode`` y
    ``priority`` tienen default (``None`` / ``normal``) para que un dict anterior a esas
    columnas siga validando. ``completed_at`` es cuándo se completó (``None`` si está
    pendiente, o si se hizo antes de que se guardara). ``position`` es el lugar que
    le dio la persona al reordenar (``None`` si nunca se movió).
    """

    id: UUID
    title: _Title
    status: TaskStatus
    scheduled_at: datetime | None
    duration_min: _DurationMin | None
    mode: Mode | None = None
    priority: TaskPriority = TaskPriority.NORMAL
    completed_at: datetime | None = None
    position: int | None = None


class TaskCreate(YnaraBaseModel):
    """Body de ``POST /v1/tasks`` (crear).

    Form mínimo: ``title``. ``scheduled_at`` / ``duration_min`` / ``mode`` son
    opcionales (default ``None``) y ``priority`` arranca ``normal``. El ``status``
    arranca ``pending`` en el server (no se acepta del body). No hay invariante entre
    campos (a diferencia de Agenda). ``title`` hasta 200 caracteres y ``duration_min``
    hasta 43200 (30 días).
    """

    model_config = _WIRE_REQUEST_CONFIG

    title: _TitleIn
    scheduled_at: datetime | None = None
    duration_min: _DurationMinIn | None = None
    mode: Mode | None = None
    priority: TaskPriority = TaskPriority.NORMAL


# Campos del ``TaskPatch`` que la columna no admite en ``NULL``: mandarlos en ``null``
# es un 422, no un 500 de la base.
_NOT_NULL_PATCH_FIELDS = ("status", "title", "priority")


class TaskPatch(YnaraBaseModel):
    """Body de ``PATCH /v1/tasks/{id}`` (update parcial).

    Cualquier subconjunto de ``status`` / ``title`` / ``scheduled_at`` / ``mode`` /
    ``priority``; lo que no viene queda intacto (el router aplica ``exclude_unset``).
    ``{"status": ...}`` solo es el toggle del check de siempre (``useToggleTask`` y
    mobile). ``scheduled_at`` y ``mode`` se pueden limpiar con ``null`` (sin horario,
    transversal); ``status``, ``title`` y ``priority`` no (422). Un body vacío es 422:
    no hay nada que cambiar.
    """

    model_config = _WIRE_REQUEST_CONFIG

    status: TaskStatus | None = None
    title: _TitleIn | None = None
    scheduled_at: datetime | None = None
    mode: Mode | None = None
    priority: TaskPriority | None = None

    @model_validator(mode="after")
    def _check_fields(self) -> TaskPatch:
        """Al menos un campo, y ``null`` solo donde la columna lo admite.

        ``PydanticCustomError`` con ``type``/``msg`` estables y sin el valor mandado
        (regla #4; mismo patrón que ``ReminderPatch``).
        """
        if not self.model_fields_set:
            raise PydanticCustomError("task_patch_empty", "el patch no trae ningún campo.")
        for field in _NOT_NULL_PATCH_FIELDS:
            if field in self.model_fields_set and getattr(self, field) is None:
                raise PydanticCustomError(
                    "task_patch_null", "status, title y priority no aceptan null."
                )
        return self


# Las tareas que se pueden mandar juntas: una página entera de ``GET /v1/tasks``.
_REORDER_MAX = 200


class TaskReorder(YnaraBaseModel):
    """Body de ``POST /v1/tasks/reorder``: los ids en el orden que tienen que quedar.

    Puede ser una parte de la lista (la que está a la vista): se reparten los lugares que ya
    ocupaban y el resto no se mueve.
    """

    model_config = _WIRE_REQUEST_CONFIG

    ids: list[UUID] = Field(min_length=1, max_length=_REORDER_MAX)

    @model_validator(mode="after")
    def _check_unique(self) -> TaskReorder:
        if len(set(self.ids)) != len(self.ids):
            raise PydanticCustomError("task_reorder_repeated", "ids no admite repetidos.")
        return self
