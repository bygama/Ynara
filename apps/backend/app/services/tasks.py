"""Store por-request de las tareas del usuario (``tasks``, Fase D1).

Espejo de ``CalendarEventStore`` (``app/services/calendar.py``) y de los stores de
memoria (``SemanticMemoryStore``): el ``user_id`` se liga en el ``__init__`` y
**todo** query filtra por ``self._user_id`` (aislamiento estructural; el ``user_id``
nunca viaja como argumento de método, así toda fila queda forzosamente atada al
usuario del store). A diferencia de la memoria, ``tasks`` NO está cifrada (es un
dominio operativo, no el moat sagrado): el ``title`` se guarda en claro.

Operaciones:

- ``create_task(payload)``: alta de la **tool del agente**; persiste una tarea
  (``status=pending``) y devuelve un **dict serializable** (no el ORM): el id + los
  campos del wire + ``created``. IDEMPOTENTE (ver abajo): un re-run de la pasada async
  del agente con la misma tarea NO duplica filas.
- ``add_task(payload)``: alta NO idempotente del **POST REST** (``POST /v1/tasks``):
  inserta siempre y devuelve el dict del wire sin ``created``.
- ``update_task(task_id, updates)``: update parcial (``PATCH /v1/tasks/{id}``); ``None``
  si la tarea no existe o es ajena.
- ``list_tasks()``: lista TODAS las tareas del usuario, pending primero, luego en el orden
  que les dio la persona y después por ``scheduled_at`` ASC, como dicts serializables.
- ``reorder(ids)``: guarda el orden a mano de los pendientes; ``False`` si alguna tarea no
  existe o es ajena (y no cambia nada).
- ``set_status(task_id, status)``: togglea el estado de UNA tarea del usuario;
  devuelve el dict serializable, o ``None`` si la tarea no existe o es ajena (el
  caller HTTP traduce el ``None`` a un 404 sin oráculo).
- ``delete_task(task_id)``: borra UNA tarea del usuario; ``False`` si no existe o es
  ajena (el mismo 404 sin oráculo).

IDEMPOTENCIA (ADR-021, invariante de la pasada async): ``create_task`` deduplica por
la tupla natural ``(user_id, title, scheduled_at, duration_min)``. Si ya existe una
tarea del usuario con esos cuatro valores, se devuelve la existente en vez de
INSERTAR otra. Esto vuelve la tool idempotente ante un reintento de Celery (la pasada
del agente vuelve a correr el mismo turno → vuelve a emitir el mismo
``task.create_task`` → no crea la tarea dos veces). La tupla incluye ``duration_min``
(espejando ``CalendarEventStore``) para evitar que un retry con duración distinta
devuelva silenciosamente la primera tarea (corrupción silenciosa). Ambos campos
nullable usan ``IS NULL`` cuando son ``None`` (en SQL ``NULL = NULL`` es ``NULL``,
no ``TRUE``, así que sin esto las tareas sin horario/duración no deduplicarían).

Solo hace ``flush`` (NO ``commit``): el commit lo da el caller (el ``worker_session``
de la pasada async al salir del bloque, el router HTTP, o el fixture en tests), en la
misma transacción donde corre el tool loop.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import TaskStatus
from app.models.task import Task
from app.models.user import User
from app.schemas.task import TaskCreate, TaskOut


class TaskStore:
    """Store por-request de ``tasks``, ligado a un ``user_id``.

    El ``user_id`` se liga en el constructor: todo query filtra por
    ``self._user_id`` (aislamiento estructural, igual que ``CalendarEventStore`` y
    los stores de memoria).
    """

    def __init__(self, session: AsyncSession, user_id: UUID) -> None:
        self._session = session
        self._user_id = user_id

    async def create_task(self, payload: TaskCreate) -> dict[str, object]:
        """Persiste una tarea del usuario (idempotente) y devuelve un dict serializable.

        El ``status`` arranca ``pending`` (igual que ``POST /v1/tasks``: no se acepta
        del payload).

        IDEMPOTENCIA: si ya existe una tarea del usuario con la misma tupla natural
        ``(title, scheduled_at, duration_min)``, se devuelve ESA tarea (sin INSERTAR
        otra). Así un reintento de la pasada async del agente no crea el mismo to-do
        dos veces (ADR-021). La tupla incluye ``duration_min`` (espejando
        ``CalendarEventStore._find_duplicate``) para evitar que un retry con duración
        distinta devuelva silenciosamente la primera tarea. Solo hace ``flush``: el
        commit lo da el caller.

        Returns:
            Dict serializable (JSON-safe) de la tarea: ``id`` + los campos del wire
            (``TaskOut``), nunca el objeto ORM ni ``user_id`` interno, más ``created``:
            ``True`` solo si esta llamada insertó la fila.
        """
        existing = await self._find_duplicate(
            title=payload.title,
            scheduled_at=payload.scheduled_at,
            duration_min=payload.duration_min,
        )
        if existing is not None:
            return {**self._to_result(existing), "created": False}
        return {**await self._insert(payload), "created": True}

    async def add_task(self, payload: TaskCreate) -> dict[str, object]:
        """Alta NO idempotente (``POST /v1/tasks``): INSERTA siempre, ``status`` ``pending``.

        Un usuario que suma un pendiente a mano espera que se cree, aunque sea idéntico a
        otro (mismo criterio que ``ReminderStore.add_reminder``). Devuelve el dict del
        wire SIN la clave ``created`` (esa es de la tool del agente). Solo ``flush``; el
        commit lo da el router.
        """
        return await self._insert(payload)

    async def update_task(
        self, task_id: UUID, updates: dict[str, object]
    ) -> dict[str, object] | None:
        """Update PARCIAL de una tarea del usuario; ``None`` si ajena/inexistente.

        Aplica solo los campos de ``updates`` (el router los filtra con
        ``exclude_unset``, así un ``null`` explícito en ``scheduled_at``/``mode`` limpia
        el campo). Filtra por ``self._user_id`` (aislamiento). Solo ``flush``.
        """
        task = await self._get_owned(task_id)
        if task is None:
            return None
        for field, value in updates.items():
            if field != "status":
                setattr(task, field, value)
        if "status" in updates:
            self._apply_status(task, TaskStatus(updates["status"]))
        await self._session.flush()
        await self._session.refresh(task)
        return self._to_result(task)

    async def _insert(self, payload: TaskCreate) -> dict[str, object]:
        """INSERTA una tarea del usuario (``status=pending``) y devuelve el dict del wire."""
        task = Task(
            user_id=self._user_id,
            title=payload.title,
            status=TaskStatus.PENDING,
            scheduled_at=payload.scheduled_at,
            duration_min=payload.duration_min,
            mode=payload.mode,
            priority=payload.priority,
        )
        self._session.add(task)
        await self._session.flush()
        await self._session.refresh(task)
        return self._to_result(task)

    async def list_tasks(
        self, *, limit: int | None = None, offset: int = 0, latest_done_first: bool = False
    ) -> list[dict[str, object]]:
        """Lista las tareas del usuario, pending primero, orden a mano y horario ASC.

        Filtra por ``user_id`` (aislamiento). Orden sensato para el dashboard "Hoy":
        las pendientes arriba (lo que falta hacer), y dentro de cada grupo las que la
        persona ordenó a mano (``position``) y después el resto por
        ``scheduled_at`` ASC (la próxima primero; las sin horario al final, porque
        ``NULL`` ordena último con ``nulls_last``). El último criterio, ``id`` ASC, hace
        el orden total: todas las tareas sin horario empatan, y sin él el ``offset``
        podía saltear o repetir alguna. Read-only (no muta nada).

        ``limit`` es un tope opcional de filas. ``None`` (default) preserva el
        comportamiento sin tope. La superficie del agente (``AgentListTasksTool``)
        pasa un cap acotado (``AGENT_LIST_RESULT_LIMIT``) para no volcar miles de
        tareas al context window del LLM; el CRUD HTTP (``GET /v1/tasks``) pasa el
        ``limit``/``offset`` de la paginación (acota la query en el camino caliente
        del dashboard). ``offset`` (default 0) saltea filas para paginar; con el
        mismo orden estable de arriba, páginas sucesivas no se solapan.

        ``latest_done_first`` (el dashboard) pone entre las hechas la última completada
        primero y las que no tienen ``completed_at`` al final: si no, con muchas hechas
        viejas las de hoy quedan fuera de la primera página. Las pendientes no cambian.

        Returns:
            Lista de dicts serializables (``TaskOut``), una por tarea.
        """
        # Solo entre las hechas: una pendiente con una fecha vieja no salta al principio.
        completed_at = case((Task.status == TaskStatus.DONE, Task.completed_at))
        done_order = (completed_at.desc().nulls_last(),) if latest_done_first else ()
        stmt = (
            select(Task)
            .where(Task.user_id == self._user_id)
            .order_by(
                # pending (estado del enum) antes que done: comparamos contra el
                # valor pending para que el bool ordene pending=False primero.
                (Task.status != TaskStatus.PENDING),
                *done_order,
                Task.position.asc().nulls_last(),
                Task.scheduled_at.asc().nulls_last(),
                Task.id.asc(),
            )
        )
        if limit is not None:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def list_upcoming_pending(
        self, *, after: datetime, limit: int
    ) -> list[dict[str, object]]:
        """Tareas PENDIENTES del usuario con horario A FUTURO (``scheduled_at > after``).

        Ordenadas por horario ASC y acotadas a ``limit``: empuja el filtro (estado +
        futuro) a SQL en vez de traer toda la tabla y filtrar en Python (evita la
        regresión de API-002 en el camino caliente del dashboard Hoy). Usa el índice
        ``(user_id, scheduled_at)``. Filtra por ``user_id`` (aislamiento). Read-only.

        Alimenta las sugerencias de ``GET /v1/suggestions`` (nudges de preparación).
        """
        stmt = (
            select(Task)
            .where(
                Task.user_id == self._user_id,
                Task.status == TaskStatus.PENDING,
                Task.scheduled_at.is_not(None),
                Task.scheduled_at > after,
            )
            .order_by(Task.scheduled_at.asc())
            .limit(limit)
        )
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def list_done_between(
        self, from_dt: datetime, to_dt: datetime
    ) -> list[dict[str, object]]:
        """Tareas que se completaron en ``[from_dt, to_dt)``, la última primero.

        Las que ya estaban hechas antes de que existiera ``completed_at`` no tienen fecha y
        no aparecen. Filtra por ``user_id`` (aislamiento). Read-only.

        Alimenta los highlights del recap de ``GET /v1/recap``.
        """
        stmt = (
            select(Task)
            .where(
                Task.user_id == self._user_id,
                Task.status == TaskStatus.DONE,
                Task.completed_at >= from_dt,
                Task.completed_at < to_dt,
            )
            .order_by(Task.completed_at.desc(), Task.id.asc())
        )
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def count_pending(self) -> int:
        """Cuenta las tareas PENDIENTES del usuario (para el recap). Read-only.

        Filtra por ``user_id`` (aislamiento). Un COUNT acotado, no trae filas.
        """
        stmt = (
            select(func.count())
            .select_from(Task)
            .where(Task.user_id == self._user_id, Task.status == TaskStatus.PENDING)
        )
        return (await self._session.execute(stmt)).scalar_one()

    async def get_task(self, task_id: UUID) -> dict[str, object] | None:
        """Una tarea del usuario como dict serializable, o ``None`` si es ajena/inexistente.

        Lo usa ``task.complete_task`` para saber si el estado cambia. Filtra por
        ``self._user_id`` (aislamiento).
        """
        task = await self._get_owned(task_id)
        return None if task is None else self._to_result(task)

    async def set_status(self, task_id: UUID, status: TaskStatus) -> dict[str, object] | None:
        """Setea el ``status`` de UNA tarea del usuario; devuelve el dict o ``None``.

        Busca la tarea por id Y ``user_id`` (aislamiento estructural: jamás matchea la
        de otro usuario). Si no existe o es ajena, devuelve ``None`` (el caller HTTP lo
        traduce a un 404 sin oráculo). Si existe, le fija el ``status`` y devuelve el
        dict serializable. Solo hace ``flush``: el commit lo da el caller.

        Returns:
            El dict serializable (``TaskOut``) de la tarea actualizada, o ``None`` si
            no existe / es de otro usuario.
        """
        task = await self._get_owned(task_id)
        if task is None:
            return None
        self._apply_status(task, status)
        await self._session.flush()
        await self._session.refresh(task)
        return self._to_result(task)

    async def reorder(self, ids: list[UUID]) -> bool:
        """Deja los pendientes de ``ids`` en ese orden; ``False`` si alguna tarea no es del user.

        ``ids`` puede ser una parte de la lista: esos pendientes se reparten los lugares que
        ya ocupaban y los demás no se mueven. Una hecha se ignora (se pudo completar en otro
        dispositivo). La fila del usuario se bloquea para que dos pedidos a la vez no mezclen
        sus órdenes, y las de las tareas, siempre por ``id``, para que un borrado simultáneo
        espere o ya no aparezca. Solo ``flush``.
        """
        await self._session.execute(
            select(User.id).where(User.id == self._user_id).with_for_update(key_share=True)
        )
        stmt = (
            select(Task)
            .where(
                Task.user_id == self._user_id,
                or_(Task.status == TaskStatus.PENDING, Task.id.in_(ids)),
            )
            .order_by(Task.id)
            .with_for_update(key_share=True)
        )
        tasks = {row.id: row for row in (await self._session.execute(stmt)).scalars().all()}
        if any(task_id not in tasks for task_id in ids):
            return False
        moved = set(ids)
        wanted = (tasks[i] for i in ids if tasks[i].status == TaskStatus.PENDING)
        # El orden de ``list_tasks``: el lugar, el horario (sin uno, al final) y el ``id``.
        pending = sorted(
            (t for t in tasks.values() if t.status == TaskStatus.PENDING),
            key=lambda t: (
                (t.position is None, t.position or 0),
                (t.scheduled_at is None, t.scheduled_at or datetime.min.replace(tzinfo=UTC)),
                t.id,
            ),
        )
        for position, task in enumerate(pending):
            (next(wanted) if task.id in moved else task).position = position
        await self._session.flush()
        return True

    async def delete_task(self, task_id: UUID) -> bool:
        """Borra una tarea del usuario; ``True`` si existía, ``False`` si ajena/inexistente.

        Filtra por ``self._user_id`` (aislamiento): el router traduce ``False`` a un 404
        sin oráculo de existencia ajena. Solo ``flush``; el commit lo da el caller.
        """
        task = await self._get_owned(task_id)
        if task is None:
            return False
        await self._session.delete(task)
        await self._session.flush()
        return True

    @staticmethod
    def _apply_status(task: Task, status: TaskStatus) -> None:
        """Cambia el estado y cuándo se completó: repetir ``done`` no mueve la fecha."""
        if status == TaskStatus.PENDING:
            task.completed_at = None
        elif task.status != TaskStatus.DONE:
            task.completed_at = datetime.now(UTC)
        task.status = status

    async def _get_owned(self, task_id: UUID) -> Task | None:
        """Devuelve la tarea del usuario por id, o ``None`` si no existe / es ajena.

        Filtra por ``self._user_id`` (aislamiento estructural): una tarea de otro
        usuario es indistinguible de una inexistente (sin oráculo de existencia).
        """
        stmt = select(Task).where(Task.id == task_id, Task.user_id == self._user_id)
        return (await self._session.execute(stmt)).scalars().first()

    async def _find_duplicate(
        self, *, title: str, scheduled_at: object, duration_min: object
    ) -> Task | None:
        """Devuelve una tarea del usuario con la misma tupla natural, o ``None``.

        La tupla ``(user_id, title, scheduled_at, duration_min)`` identifica "el
        mismo to-do conversado": el dedupe que vuelve idempotente a ``create_task``
        ante un reintento de la pasada async (ADR-021). Filtra por ``self._user_id``
        (aislamiento estructural): jamás matchea la tarea de otro usuario.

        Ambos campos son nullable: cuando son ``None`` se compara con ``IS NULL``
        (en SQL ``NULL = NULL`` da ``NULL``, no ``TRUE``, así que sin esta rama dos
        tareas con el mismo campo NULL nunca deduplicarían). Mismo patrón que
        ``CalendarEventStore._find_duplicate`` que incluye ``duration_min`` en su
        clave de dedup.
        """
        # Una ya hecha no cuenta: «anotame comprar pan» de nuevo es otra.
        stmt = select(Task).where(
            Task.user_id == self._user_id,
            Task.title == title,
            Task.status == TaskStatus.PENDING,
        )
        if scheduled_at is None:
            stmt = stmt.where(Task.scheduled_at.is_(None))
        else:
            stmt = stmt.where(Task.scheduled_at == scheduled_at)
        if duration_min is None:
            stmt = stmt.where(Task.duration_min.is_(None))
        else:
            stmt = stmt.where(Task.duration_min == duration_min)
        return (await self._session.execute(stmt)).scalars().first()

    @staticmethod
    def _to_result(row: Task) -> dict[str, object]:
        """Proyecta el ORM al dict serializable del wire (``TaskOut``).

        Devuelve el shape que ve el modelo / el caller: ``id`` + campos de la tarea,
        SIN ``user_id`` / ``created_at`` / ``updated_at`` (mismo contrato que
        ``TaskOut``, que no los expone). ``model_dump(mode="json")`` deja todo
        JSON-safe (UUID → str, datetime → ISO), apto para el resultado de una tool
        (que se serializa con ``json.dumps`` en el tool loop).
        """
        return TaskOut.model_validate(row).model_dump(mode="json")
