"""CRUD del dominio **TAREAS** (Fase D1, espejo de Agenda/ADR-023): ``GET`` /
``POST`` / ``PATCH`` / ``DELETE`` sobre ``/v1/tasks``.

El dashboard "Hoy" de la web consume estos endpoints. El contrato del wire vive en
``packages/shared-schemas/src/today.ts`` y lo espejan los schemas
``app/schemas/task.py`` ("Pydantic gana, Zod sigue"). Las tareas se crean por dos
caminos: el **agente** desde la conversación (``task.create_task``, ver
``app/llm/tools/task.py``; idempotente ante reintentos) y la persona a mano desde Hoy
(«Sumar un pendiente», ``POST /v1/tasks``; inserta siempre, como ``POST /v1/reminders``).

Las 5 rutas comparten el MISMO aislamiento por usuario: el ``user_id`` sale del JWT
(``CurrentUser``) y todo query filtra por él. ``POST``, ``PATCH`` y ``DELETE`` commitean.

Decisiones de diseño (mismas que ``events.py`` / ``sessions.py``, NO re-litigar):

(1) Aislamiento sin oráculo. Una tarea inexistente y una tarea de otro usuario dan
    el MISMO 404 (mismo status + mismo ``detail``) al editar, borrar o reordenar; nunca se
    revela la existencia de una tarea ajena. El ``GET /tasks`` lista SOLO las del user
    (``WHERE user_id == current``) y su ``total`` es el conteo del user.

(2) Orden sensato: pending primero (lo que falta hacer), luego el que la persona les dio a
    mano (``POST /tasks/reorder``) y después por ``scheduled_at`` ASC (la próxima primero;
    las sin horario al final). Lo resuelve el store.

(3) ``status`` arranca ``pending`` en el alta (no se acepta del body). El ``PATCH`` es
    parcial (``status``, ``title``, ``scheduled_at``, ``mode``, ``priority``); con
    ``{"status": ...}`` solo sigue siendo el toggle del check (el front manda el opuesto).

(4) Rate-limit por user_id ANTES de tocar la DB (fail-open). Las 5 rutas comparten
    UN bucket por ``user_id`` (mismo patrón que ``/v1/events``): el guard 429 corre
    ANTES de cualquier query, así un usuario throttleado no consume conexiones del
    pool. fail-OPEN si Redis cae (``incr_with_ttl`` => 0 => permite). 429 con
    ``Retry-After`` + ``detail`` neutro (regla #4).

(5) Mirror sin nada de más. ``TaskOut`` NO expone ``user_id`` / ``created_at`` /
    ``updated_at`` (el contrato del front no los declara); el envelope
    ``TasksResponse`` (``items`` + ``total``) vive en ``app/schemas/task_api.py``
    (no sagrado). ``POST`` y ``PATCH`` devuelven el ``TaskOut`` SOLO (no el envelope),
    igual que ``useToggleTask()`` lo valida con ``TaskSchema.parse``; el ``POST`` no
    lleva la clave ``created`` de la tool del agente.
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, select

from app.api.v1._http import too_many_requests
from app.core.config import get_settings
from app.core.deps import CurrentUser, DbSession, TokenStoreDep
from app.core.ratelimit import check_tasks_rate_limit
from app.models.task import Task
from app.schemas.task import TaskCreate, TaskOut, TaskPatch, TaskReorder
from app.schemas.task_api import TasksResponse
from app.services.tasks import TaskStore

router = APIRouter()

# Default + cap de la paginación de ``GET /v1/tasks``. El default es generoso
# (no 50 como ``/sessions``) porque el dashboard "Hoy" renderiza la lista entera
# del día, no una página navegable; el cap solo acota el caso patológico (la query
# sin tope que era el bug API-002) sin truncar un uso realista. Igual exponemos
# ``offset`` para que el cliente pueda paginar si alguna vez supera el cap.
_LIMIT_DEFAULT = 100
_LIMIT_MAX = 200

# Detail ÚNICO del 404 de una tarea por id: ajena e inexistente comparten este
# mensaje (sin oráculo de existencia ajena).
_NOT_FOUND_DETAIL = "tarea no encontrada"


@router.get("/tasks", response_model=TasksResponse, status_code=200)
async def list_tasks(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    limit: Annotated[int, Query(ge=1, le=_LIMIT_MAX)] = _LIMIT_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> TasksResponse:
    """Lista las tareas del usuario: pending primero, el orden a mano y ``scheduled_at`` ASC.

    - AISLAMIENTO: ``WHERE user_id == current`` en el SELECT (vía ``TaskStore``) y en
      el COUNT; solo las tareas del user, y ``total`` es el conteo COMPLETO del user
      (no el largo de la página) para que el cliente pueda paginar.
    - Orden (decisión #2): pending arriba, el orden a mano y luego el horario (en el store).
      Las hechas, la última completada primero: las de hoy entran en la primera página.
    - Paginación (API-002): ``limit`` ∈ ``[1, 200]`` (default 100), ``offset`` ≥ 0;
      acota la query del camino caliente del dashboard (antes traía TODAS las filas
      sin tope). FastAPI devuelve 422 fuera de rango. El front no manda estos params
      y recibe el default (backward-compatible: el shape ``items``/``total`` no cambia).
    - Solo lectura: un SELECT (vía store) + un COUNT, sin mutar nada.
    - Rate-limit (decisión #4): bucket por ``user_id`` compartido con las 5 rutas,
      ANTES de tocar la DB. fail-open si Redis cae. 429 + ``Retry-After`` al cruzar.

    Returns:
        ``TasksResponse`` con ``items`` (la página) + ``total`` (del user).
    """
    if not await check_tasks_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().tasks_window_seconds)

    items = await TaskStore(session, user_id).list_tasks(
        limit=limit, offset=offset, latest_done_first=True
    )

    total = await session.scalar(
        select(func.count()).select_from(Task).where(Task.user_id == user_id)
    )

    # ``list_tasks`` devuelve dicts JSON-safe (``_to_result`` => ``model_dump(mode="json")``:
    # id/status/scheduled_at como str), porque el MISMO store alimenta el tool loop del
    # agente, que serializa con ``json.dumps``. Re-validar esos dicts del wire bajo el
    # ``strict=True`` heredado de ``YnaraBaseModel`` los rechazaría (un ``str`` no es
    # instancia de ``UUID``/``TaskStatus``/``datetime``), así que se re-hidratan con
    # ``strict=False`` —MISMO criterio que los schemas de request, que parsean JSON del
    # wire sin strict—. El round-trip es lossless (los dicts ya son un ``TaskOut`` válido)
    # y las instancias resultantes traen tipos reales, así que la revalidación strict de
    # FastAPI sobre ``response_model`` (lee atributos nativos) las acepta.
    return TasksResponse(
        items=[TaskOut.model_validate(item, strict=False) for item in items],
        total=total or 0,
    )


@router.post("/tasks", response_model=TaskOut, status_code=201)
async def create_task(
    payload: TaskCreate,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> TaskOut:
    """Crea un pendiente del usuario y devuelve el ``TaskOut`` (201).

    - El ``user_id`` sale del JWT (no del body); el ``status`` arranca ``pending``
      (decisión #3) y ``priority``, si no viene, ``normal``.
    - ``add_task`` INSERTA siempre (no deduplica, a diferencia de la tool del agente):
      un alta explícita de la persona debe crear el pendiente.
    - Rate-limit (decisión #4): ANTES de tocar la DB. fail-open si Redis cae.
    - Commitea y devuelve la tarea creada (el ``TaskOut`` SOLO, sin ``created``).

    Returns:
        ``TaskOut`` de la tarea recién creada.
    """
    if not await check_tasks_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().tasks_window_seconds)

    created = await TaskStore(session, user_id).add_task(payload)
    await session.commit()

    return TaskOut.model_validate(created, strict=False)


@router.post("/tasks/reorder", status_code=204)
async def reorder_tasks(
    payload: TaskReorder,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> None:
    """Guarda el orden a mano de los pendientes (204, sin body).

    - ``ids`` son pendientes del usuario, en el orden que tienen que quedar. Puede ser una
      parte de la lista: se reparten los lugares que ya ocupaban y el resto no se mueve.
    - Si una sola tarea no existe O es de otro usuario -> el MISMO 404 (decisión #1) y no
      cambia nada. Una ya hecha se ignora.
    - Rate-limit (decisión #4): ANTES de tocar la DB. fail-open si Redis cae.
    """
    if not await check_tasks_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().tasks_window_seconds)

    if not await TaskStore(session, user_id).reorder(payload.ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_NOT_FOUND_DETAIL,
        )

    await session.commit()


@router.patch("/tasks/{task_id}", response_model=TaskOut, status_code=200)
async def patch_task(
    task_id: UUID,
    payload: TaskPatch,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> TaskOut:
    """Update PARCIAL de una tarea del usuario; devuelve el ``TaskOut``.

    - Busca la tarea por id (vía ``TaskStore``, que filtra por ``user_id``). Si no
      existe O pertenece a otro usuario -> 404 con el MISMO ``detail`` (sin oráculo de
      existencia ajena, decisión #1).
    - Aplica SOLO los campos enviados (``exclude_unset``): ``{"status": ...}`` es el
      toggle del check; ``title`` corrige, ``scheduled_at`` pasa a otro día (``null`` lo
      deja sin horario), ``mode`` retinta (``null``: transversal) y ``priority`` marca
      lo importante. Body vacío o ``null`` en ``status``/``title``/``priority`` -> 422.
    - Rate-limit (decisión #4): ANTES de tocar la DB. fail-open si Redis cae.
    - Commitea y devuelve la tarea actualizada (el ``TaskOut`` SOLO, decisión #5).

    Returns:
        ``TaskOut`` de la tarea actualizada.
    """
    if not await check_tasks_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().tasks_window_seconds)

    updated = await TaskStore(session, user_id).update_task(
        task_id, payload.model_dump(exclude_unset=True)
    )

    # Aislamiento sin oráculo: tarea inexistente y tarea ajena dan el MISMO 404.
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_NOT_FOUND_DETAIL,
        )

    await session.commit()

    # ``update_task`` devuelve un dict JSON-safe (mismo ``_to_result`` que ``list_tasks``);
    # se re-hidrata con ``strict=False`` por la misma razón (ver ``list_tasks``).
    return TaskOut.model_validate(updated, strict=False)


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_task(
    task_id: UUID,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> None:
    """Borra una tarea del usuario (204, sin body).

    - Si no existe O pertenece a otro usuario -> 404 con el MISMO ``detail`` (sin
      oráculo de existencia ajena, decisión #1).
    - Rate-limit (decisión #4): ANTES de tocar la DB. fail-open si Redis cae.
    - Commitea el borrado y devuelve 204 No Content.
    """
    if not await check_tasks_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().tasks_window_seconds)

    if not await TaskStore(session, user_id).delete_task(task_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_NOT_FOUND_DETAIL,
        )

    await session.commit()
