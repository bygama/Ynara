"""Store por-request de los recordatorios del usuario (``reminders``, PR-C).

Espejo de ``CalendarEventStore`` / ``TaskStore``: el ``user_id`` se liga en el
``__init__`` y **todo** query filtra por ``self._user_id`` (aislamiento estructural; el
``user_id`` nunca viaja como argumento de método). A diferencia de la memoria,
``reminders`` NO está cifrada (dominio operativo): el ``text`` se guarda en claro (pero
NUNCA se loguea — regla #4).

Operaciones:

- ``create_reminder(payload)``: alta IDEMPOTENTE para la **tool del agente** — deduplica
  por la tupla natural ``(user_id, text, remind_at)``; ``status`` arranca ``pending``.
  ``flush`` (no commit).
- ``add_reminder(payload)``: alta NO idempotente para el **POST REST** (un usuario que
  crea explícitamente espera que se cree). ``status`` ``pending``. ``flush``.
- ``list_window(from_dt, to_dt, *, limit)``: recordatorios en ``[from_dt, to_dt)`` por
  ``remind_at`` ASC — para el tool ``reminder.list`` (cap ``AGENT_LIST_RESULT_LIMIT``).
- ``list_all(*, limit, offset)``: todos los del user por ``remind_at`` ASC (desempate por
  ``id``, para paginar sin saltear ni repetir) — para el GET y, con los pendientes primero
  (``past_occurrences=False``), para ``reminder.list``
  (sin ``limit``, todos de una: el export completo de la cuenta).
- ``update_reminder(id, updates)`` / ``delete_reminder(id)``: edición/borrado por id con
  aislamiento (``None``/``False`` si ajeno/inexistente → 404 sin oráculo). Deshacer un
  ``done`` vencido lo deja en ``sent`` (no se vuelve a despachar).
- ``postpone(id, remind_at)``: lo pasa a otra hora; de uno que se repite, solo ese día.

Recordatorios que se repiten (ADR-042 D4b): la serie es UNA fila con ``recurrence``, y su
``remind_at`` es siempre la próxima fecha. Al despacharla, o al marcarla hecha,
``close_occurrence`` deja ese día como fila aparte (``series_id``) y corre la serie a la
fecha siguiente. Así el id de la serie no cambia y «Hecho» toca un solo día. Las fechas salen
de ``recurrence_start``, la hora de reloj que se pidió.

Solo hace ``flush`` (NO ``commit``): el commit lo da el caller (router HTTP / fixture).
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import case, delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.recurrence import MAX_SERIES, local_wall, next_occurrence
from app.core.timezones import tz_or_app
from app.enums import ReminderStatus
from app.models.reminder import Reminder
from app.models.user import User
from app.schemas.reminder import ReminderCreate, ReminderOut

# Cuánto quedan los días ya despachados de una serie: sin tope, uno diario suma 365 filas
# por año.
OCCURRENCE_RETENTION = timedelta(days=7)


class RecurrenceEndedError(ValueError):
    """La regla no tiene ninguna fecha desde la pedida (``UNTIL`` ya pasó)."""


def next_remind_at(reminder: Reminder, *, tz: str, now: datetime) -> datetime | None:
    """La fecha que sigue a la actual de la serie y todavía no pasó, o ``None`` si terminó.

    Una regla guardada que no se puede evaluar también termina: si diera error, la fila
    quedaría vencida para siempre, primera en la cola del despacho.
    """
    if reminder.recurrence is None:
        return None
    try:
        return next_occurrence(
            reminder.recurrence,
            _start_of(reminder),
            tz=tz,
            after=max(reminder.remind_at, now),
        )
    except ValueError:
        return None


def _wall_or_ended(at: datetime, tz: str) -> datetime:
    """``local_wall``, o ``RecurrenceEndedError`` si en ese huso se pasa del año 9999."""
    try:
        return local_wall(at, tz)
    except OverflowError:
        raise RecurrenceEndedError from None


def _start_of(reminder: Reminder) -> datetime:
    return reminder.recurrence_start or reminder.remind_at


async def move_series_to_zone(
    session: AsyncSession, user_id: UUID, *, old: str, new: str, now: datetime
) -> None:
    """Cambió el huso de la persona: la próxima fecha de cada serie queda a la misma hora de
    reloj del mismo día. Si en el huso nuevo esa hora ya pasó, se deja como estaba. Solo ``flush``.

    Una que ya había quedado así en un cambio anterior no marca su hora en ``old``, y el día
    tampoco es confiable: se busca de nuevo en la regla.
    """
    stmt = (
        select(Reminder)
        .where(
            Reminder.user_id == user_id,
            Reminder.status == ReminderStatus.PENDING,
            Reminder.recurrence_start.is_not(None),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    rows = list((await session.execute(stmt)).scalars())
    # Sin tope, porque hay que moverlas todas; en otro hilo, para no frenar al resto.
    moved = await asyncio.to_thread(lambda: [_in_zone(r, old=old, new=new, now=now) for r in rows])
    for row, at in zip(rows, moved, strict=True):
        if at is not None and at > now:
            row.remind_at = at
    await session.flush()


def _in_zone(row: Reminder, *, old: str, new: str, now: datetime) -> datetime | None:
    start = _start_of(row)
    try:
        current = local_wall(row.remind_at, old)
        if current.time() == start.time().replace(microsecond=0):
            return datetime.combine(
                current.date(), current.time(), tzinfo=ZoneInfo(tz_or_app(new))
            ).astimezone(UTC)
        return next_occurrence(row.recurrence or "", start, tz=new, after=now)
    except (OverflowError, ValueError):  # el año 9999, o una regla que no se lee
        return None


def occurrence_id(reminder: Reminder, next_at: datetime | None) -> UUID:
    """El id de la fila que deja la fecha actual (ver ``close_occurrence``).

    Sale de la serie y la fecha: si el aviso salió pero guardar falló, el reintento manda el
    mismo ``tag`` (el navegador lo reemplaza) y los botones del primero siguen sirviendo.
    """
    if next_at is None:
        return reminder.id
    return _day_id(reminder.id, reminder.remind_at)


def _day_id(series_id: UUID, at: datetime) -> UUID:
    return uuid5(series_id, at.astimezone(UTC).isoformat())


async def close_occurrence(
    session: AsyncSession,
    reminder: Reminder,
    *,
    status: ReminderStatus,
    next_at: datetime | None,
) -> Reminder:
    """Cierra la fecha actual de ``reminder`` con ``status`` y devuelve la fila de ese día.

    Sin ``next_at`` (avisa una vez, o era la última fecha de la serie) es la misma fila, que
    deja de repetirse. Con ``next_at`` es una fila nueva y la serie queda ``pending`` en esa
    fecha; de paso se borran los días viejos de la serie. Solo ``flush``.
    """
    if next_at is None:
        reminder.status = status
        reminder.recurrence = reminder.recurrence_start = None
        await session.flush()
        return reminder
    row_id = occurrence_id(reminder, next_at)
    # Puede existir: «Hecho» antes de hora y después la serie se movió a esa misma fecha.
    occurrence = await session.get(Reminder, row_id)
    if occurrence is None:
        occurrence = Reminder(id=row_id, user_id=reminder.user_id, series_id=reminder.id)
        session.add(occurrence)
    occurrence.text = reminder.text
    occurrence.remind_at = reminder.remind_at
    occurrence.status = status
    await session.execute(
        delete(Reminder)
        .where(
            Reminder.series_id == reminder.id,
            Reminder.status != ReminderStatus.PENDING,
            Reminder.remind_at < reminder.remind_at - OCCURRENCE_RETENTION,
        )
        .execution_options(synchronize_session=False)
    )
    reminder.remind_at = next_at
    reminder.status = ReminderStatus.PENDING
    await session.flush()
    return occurrence


class ReminderStore:
    """Store por-request de ``reminders``, ligado a un ``user_id``."""

    def __init__(self, session: AsyncSession, user_id: UUID) -> None:
        self._session = session
        self._user_id = user_id

    async def create_reminder(self, payload: ReminderCreate) -> dict[str, object]:
        """Alta IDEMPOTENTE de un recordatorio (tool del agente) — dedup por tupla natural.

        Si ya existe un recordatorio del usuario con la misma tupla
        ``(text, remind_at, recurrence)``, se devuelve ESE (sin INSERTAR otro): así un
        reintento de la pasada async del agente no crea el mismo aviso dos veces (ADR-021).
        ``status`` arranca ``pending``. Solo ``flush``; el commit lo da el caller. El dict
        lleva ``created``: ``True`` solo si esta llamada insertó la fila.
        """
        payload, start = await self._on_the_rule(payload)
        existing = await self._find_duplicate(payload)
        if existing is not None:
            return {**self._to_result(existing), "created": False}
        return {**await self._insert(payload, start), "created": True}

    async def add_reminder(self, payload: ReminderCreate) -> dict[str, object]:
        """Alta NO idempotente (POST REST): INSERTA siempre, ``status`` ``pending``.

        Un usuario que crea explícitamente un recordatorio espera que se cree, aunque sea
        idéntico a otro. Solo ``flush``; el commit lo da el router.
        """
        return await self._insert(*await self._on_the_rule(payload))

    async def _on_the_rule(self, payload: ReminderCreate) -> tuple[ReminderCreate, datetime | None]:
        """Con ``recurrence``, corre ``remind_at`` a la primera fecha futura de la regla.

        «Todos los días a las 9», pedido a las 15, arranca mañana. Devuelve también la hora de
        reloj pedida (``recurrence_start``).
        """
        if payload.recurrence is None:
            return payload, None
        tz = await self._user_tz()
        start = _wall_or_ended(payload.remind_at, tz)
        first = next_occurrence(
            payload.recurrence,
            start,
            tz=tz,
            after=max(payload.remind_at, datetime.now(UTC)),
            inclusive=True,
        )
        if first is None:
            raise RecurrenceEndedError
        return payload.model_copy(update={"remind_at": first}), start

    async def _user_tz(self) -> str:
        """El huso de la persona: en qué hora local se repite."""
        return tz_or_app(
            await self._session.scalar(select(User.time_zone).where(User.id == self._user_id))
        )

    async def _insert(self, payload: ReminderCreate, start: datetime | None) -> dict[str, object]:
        """INSERTA un recordatorio del usuario (``status=pending``) y devuelve el dict."""
        reminder = Reminder(
            user_id=self._user_id,
            text=payload.text,
            remind_at=payload.remind_at,
            status=ReminderStatus.PENDING,
            recurrence=payload.recurrence,
            recurrence_start=start,
        )
        self._session.add(reminder)
        await self._session.flush()
        await self._session.refresh(reminder)
        return self._to_result(reminder)

    async def list_window(
        self, from_dt: datetime, to_dt: datetime, *, limit: int | None = None
    ) -> list[dict[str, object]]:
        """Recordatorios PENDING del usuario que vencen en ``[from_dt, to_dt)``, ``remind_at`` ASC.

        Filtra por ``user_id``, ``status == pending`` **y** la ventana sobre ``remind_at``.
        El filtro de status es deliberado: esta es la consulta de la tool ``reminder.list``
        (ventana), que solo debe ver recordatorios ACTIVOS (un ``sent``/``cancelled`` mezclado
        confunde al agente). El CRUD HTTP usa ``list_all`` (muestra todos). Read-only.
        ``limit`` opcional (la tool pasa ``AGENT_LIST_RESULT_LIMIT`` para no volcar miles de
        filas al context del LLM).

        Una serie guarda solo su próxima fecha: si cae antes de la ventana, sale igual con su
        primera fecha adentro. Sin eso, «¿qué tengo el viernes?» no vería lo de todos los días.
        Se miran hasta ``MAX_SERIES``, las de próxima fecha más cercana, y en otro hilo.
        """
        stmt = (
            select(Reminder)
            .where(
                Reminder.user_id == self._user_id,
                Reminder.status == ReminderStatus.PENDING,
                Reminder.remind_at >= from_dt,
                Reminder.remind_at < to_dt,
            )
            .order_by(Reminder.remind_at.asc())
        )
        if limit is not None:
            stmt = stmt.limit(limit)
        found = [self._to_result(row) for row in (await self._session.execute(stmt)).scalars()]
        series = (
            select(Reminder)
            .where(
                Reminder.user_id == self._user_id,
                Reminder.status == ReminderStatus.PENDING,
                Reminder.recurrence.is_not(None),
                Reminder.remind_at < from_dt,
            )
            .order_by(Reminder.remind_at.desc(), Reminder.id)
            .limit(MAX_SERIES)
        )
        rows = list((await self._session.execute(series)).scalars())
        if rows:
            tz = await self._user_tz()
            firsts = await asyncio.to_thread(
                lambda: [
                    next_occurrence(
                        r.recurrence or "", _start_of(r), tz=tz, after=from_dt, inclusive=True
                    )
                    for r in rows
                ]
            )
            for row, first in zip(rows, firsts, strict=True):
                if first is not None and first < to_dt:
                    found.append(self._to_result(row, remind_at=first))
            found.sort(key=lambda item: datetime.fromisoformat(str(item["remind_at"])))
        return found[:limit]

    async def list_all(
        self, *, limit: int | None = None, offset: int = 0, past_occurrences: bool = True
    ) -> list[dict[str, object]]:
        """Todos los recordatorios del usuario (``remind_at`` ASC, ``id`` ASC) — ``GET``.

        Filtra por ``user_id`` (aislamiento). Distinto de ``list_window`` (ventana de
        tiempo, tool del agente): el CRUD HTTP lista la cola completa del user.

        Desempata por ``id`` como ``CalendarEventStore.list_all``: dos recordatorios a la
        misma hora salen siempre en el mismo orden y el ``offset`` no saltea ni repite.
        ``limit`` ``None`` trae todo en una sola query (lo usa el export completo de la
        cuenta). El GET y la tool pasan siempre su ``limit``/``offset``. Con
        ``past_occurrences=False`` (la tool) no vienen los días ya pasados de una serie, y van
        primero los pendientes y después el resto, del más nuevo al más viejo: por
        fecha sola, los viejos llenarían el ``limit`` y taparían lo que viene.
        """
        stmt = select(Reminder).where(Reminder.user_id == self._user_id)
        if past_occurrences:
            stmt = stmt.order_by(Reminder.remind_at.asc(), Reminder.id.asc())
        else:
            pending = Reminder.status == ReminderStatus.PENDING
            stmt = stmt.where(or_(Reminder.series_id.is_(None), pending)).order_by(
                Reminder.status != ReminderStatus.PENDING,
                # Solo ordena los pendientes: en el resto vale NULL y decide la línea de abajo.
                case((pending, Reminder.remind_at)).asc(),
                Reminder.remind_at.desc(),
                Reminder.id.asc(),
            )
        if limit is not None:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def get_reminder(self, reminder_id: UUID) -> dict[str, object] | None:
        """Un recordatorio del usuario como dict serializable, o ``None`` si ajeno/inexistente.

        Lo usa ``reminder.cancel`` para contar en el chat qué borró. Filtra por
        ``self._user_id`` (aislamiento).
        """
        reminder = await self._get_owned(reminder_id)
        return None if reminder is None else self._to_result(reminder)

    async def update_reminder(
        self,
        reminder_id: UUID,
        updates: dict[str, object],
        *,
        occurrence_at: datetime | None = None,
        now: datetime | None = None,
    ) -> dict[str, object] | None:
        """Update PARCIAL de un recordatorio del usuario; ``None`` si ajeno/inexistente.

        Aplica solo los campos de ``updates`` (ya filtrados con ``exclude_unset`` por el
        router). Filtra por ``self._user_id`` (aislamiento). Solo ``flush``.

        Deshacer un ``done`` (pedir ``pending`` sobre un recordatorio ``done``) cuya hora
        ya pasó lo deja en ``sent``: volver a ``pending`` con ``remind_at`` vencido haría
        que el scheduler lo despache en el próximo minuto, y la persona solo quiso
        deshacer el «hecho». Si la hora (la nueva, si viene en el mismo patch) es futura,
        vuelve a ``pending`` y se despacha cuando llegue. ``now`` es inyectable (tests).

        Mover un recordatorio ya despachado (``sent``) a una hora futura, sin pedir otro
        estado, lo vuelve a ``pending``: si no, el despacho no lo vería y la hora nueva no
        avisaría (ADR-042).

        Sobre una serie, ``done`` cierra solo la fecha actual y devuelve la fila de ese día
        (ver ``_complete_series``), o la de ``occurrence_at`` si viene; cambiar la hora o la
        regla vale de ahí en adelante y deja la serie en la primera fecha futura que cae en la
        regla (``RecurrenceEndedError`` si no hay ninguna). Con ``for_update`` para no
        cruzarse con el despacho.
        """
        reminder = await self._get_owned(reminder_id, for_update=True)
        if reminder is None:
            return None
        if occurrence_at is not None and reminder.recurrence is None:
            reminder = await self._day_of(reminder, occurrence_at) or reminder
        current = now or datetime.now(UTC)
        rule = updates.get("recurrence", reminder.recurrence)
        if isinstance(rule, str):
            if reminder.recurrence is not None and reminder.status is ReminderStatus.PENDING:
                if updates.get("status") is ReminderStatus.DONE:
                    reminder.text = str(updates.get("text") or reminder.text)
                    return await self._complete_series(
                        reminder, occurrence_at=occurrence_at, now=current
                    )
                if updates == {"status": ReminderStatus.PENDING}:
                    # Deshacer con el id de la serie (una pantalla vieja): es el «Hecho» de hoy.
                    today = await self._closed_today(reminder, now=current)
                    if today is not None and today.status is ReminderStatus.DONE:
                        return await self.update_reminder(today.id, updates, now=now)
            updates = await self._reschedule(reminder, rule, updates, now=current)
        elif "recurrence" in updates:
            updates = {**updates, "recurrence_start": None}
        remind_at = updates.get("remind_at", reminder.remind_at)
        if (
            "remind_at" in updates
            and "status" not in updates
            and reminder.status is ReminderStatus.SENT
            and isinstance(remind_at, datetime)
            and remind_at > current
        ):
            updates = {**updates, "status": ReminderStatus.PENDING}
        if (
            updates.get("status") is ReminderStatus.PENDING
            and reminder.status is ReminderStatus.DONE
            and isinstance(remind_at, datetime)
            and remind_at <= current
        ):
            updates = {**updates, "status": ReminderStatus.SENT}
        for field, value in updates.items():
            setattr(reminder, field, value)
        await self._session.flush()
        await self._session.refresh(reminder)
        return self._to_result(reminder)

    async def postpone(
        self,
        reminder_id: UUID,
        remind_at: datetime,
        *,
        occurrence_at: datetime,
        now: datetime | None = None,
    ) -> dict[str, object] | None:
        """Pasa un recordatorio a otra hora; ``None`` si ajeno, inexistente, cancelado o hecho.

        Sobre una serie mueve un solo día, nunca la serie (eso es ``update_reminder``): el de
        ``occurrence_at``, la hora que mostraba la pantalla. Así una que quedó abierta, o un
        reintento, no toca la fecha siguiente, que se quedaría sin aviso.

        A una hora que ya pasó queda ``sent``: es deshacer, y no tiene que volver a avisar.
        Solo ``flush``.
        """
        day = await self._get_owned(reminder_id, for_update=True)
        if day is not None:
            day = await self._day_of(day, occurrence_at)
        if day is None or day.status in (ReminderStatus.CANCELLED, ReminderStatus.DONE):
            return None
        current = now or datetime.now(UTC)
        if day.recurrence is not None:
            day = await close_occurrence(
                self._session,
                day,
                status=ReminderStatus.PENDING,
                next_at=next_remind_at(day, tz=await self._user_tz(), now=current),
            )
        day.remind_at = remind_at
        day.status = ReminderStatus.PENDING if remind_at > current else ReminderStatus.SENT
        await self._session.flush()
        await self._session.refresh(day)
        return self._to_result(day)

    async def _day_of(self, reminder: Reminder, at: datetime) -> Reminder | None:
        """La fila de la fecha ``at`` de una serie: ella misma si es la que toca, o la de ese
        día si ya salió (aunque después se haya pospuesto). ``None`` si no está.

        Una que dejó de repetirse también puede tener días: sin uno en ``at``, es ella."""
        if reminder.remind_at == at:
            return reminder
        day = await self._get_owned(_day_id(reminder.id, at), for_update=True)
        return day or (reminder if reminder.recurrence is None else None)

    async def _complete_series(
        self, reminder: Reminder, *, occurrence_at: datetime | None, now: datetime
    ) -> dict[str, object] | None:
        """«Hecho» sobre una serie: cierra un día y devuelve su fila.

        Con ``occurrence_at``, ese día (``None`` si no está). Sin él, el que toca: si la serie
        ya cerró hoy y corrió a otro día, una pantalla sin refrescar, o un doble toque, sigue
        mandando el id de la serie: el «Hecho» es de hoy, no del próximo.
        """
        if occurrence_at is None:
            day = await self._closed_today(reminder, now=now) or reminder
        else:
            found = await self._day_of(reminder, occurrence_at)
            if found is None:
                return None
            day = found
        if day is not reminder:
            day.status = ReminderStatus.DONE
            await self._session.flush()
            return self._to_result(day)
        closed = await close_occurrence(
            self._session,
            reminder,
            status=ReminderStatus.DONE,
            next_at=next_remind_at(reminder, tz=await self._user_tz(), now=now),
        )
        return self._to_result(closed)

    async def _closed_today(self, reminder: Reminder, *, now: datetime) -> Reminder | None:
        """La fila del día de hoy, si la serie ya lo cerró y corrió a otro día."""
        tz = await self._user_tz()
        today = local_wall(now, tz).date()
        if local_wall(reminder.remind_at, tz).date() <= today:
            return None
        stmt = (
            select(Reminder)
            .where(Reminder.series_id == reminder.id, Reminder.status != ReminderStatus.CANCELLED)
            .order_by(Reminder.remind_at.desc())
            .limit(1)
            # Si el despacho la tiene tomada, se espera: sin el lock, su ``sent`` pisaría esto.
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        last = (await self._session.execute(stmt)).scalars().first()
        if last is None or local_wall(last.remind_at, tz).date() != today:
            return None
        return last

    async def _reschedule(
        self, reminder: Reminder, rule: str, updates: dict[str, object], *, now: datetime
    ) -> dict[str, object]:
        """Si cambian la hora, la regla o se reactiva, la serie va a su primera fecha futura."""
        reactivates = updates.get("status") is ReminderStatus.PENDING
        if not (reactivates or "remind_at" in updates or "recurrence" in updates):
            return updates
        at = updates.get("remind_at", reminder.remind_at)
        assert isinstance(at, datetime)
        tz = await self._user_tz()
        if "remind_at" in updates:
            start = _wall_or_ended(at, tz)
        elif "recurrence" in updates:
            # Regla nueva, misma hora: se cuenta desde la próxima fecha.
            hour = local_wall(_start_of(reminder), tz).time()
            start = datetime.combine(_wall_or_ended(at, tz).date(), hour)
        else:
            start = _start_of(reminder)
        first = next_occurrence(rule, start, tz=tz, after=max(at, now), inclusive=at > now)
        if first is None:
            raise RecurrenceEndedError
        updates = {**updates, "remind_at": first, "recurrence_start": local_wall(start, tz)}
        if reminder.status is not ReminderStatus.CANCELLED:
            updates.setdefault("status", ReminderStatus.PENDING)
        return updates

    async def delete_reminder(self, reminder_id: UUID) -> bool:
        """Borra un recordatorio del usuario; ``True`` si existía, ``False`` si ajeno/inexistente.

        Filtra por ``self._user_id`` (aislamiento): el router traduce ``False`` a un 404
        sin oráculo de existencia ajena. Solo ``flush``; el commit lo da el router.
        """
        reminder = await self._get_owned(reminder_id)
        if reminder is None:
            return False
        await self._session.delete(reminder)
        await self._session.flush()
        return True

    async def _get_owned(self, reminder_id: UUID, *, for_update: bool = False) -> Reminder | None:
        """Devuelve el recordatorio del usuario por id, o ``None`` si ajeno/inexistente.

        Filtra por ``self._user_id`` (aislamiento estructural): uno de otro usuario es
        indistinguible de uno inexistente (sin oráculo de existencia ajena).
        """
        stmt = select(Reminder).where(Reminder.id == reminder_id, Reminder.user_id == self._user_id)
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        return (await self._session.execute(stmt)).scalars().first()

    async def _find_duplicate(self, payload: ReminderCreate) -> Reminder | None:
        """Devuelve un recordatorio del usuario con la misma tupla natural, o ``None``.

        La tupla ``(user_id, text, remind_at, recurrence)`` identifica "el mismo aviso
        conversado": el dedupe que vuelve idempotente a ``create_reminder`` ante un reintento
        de la pasada async (ADR-021). Filtra por ``self._user_id`` (aislamiento estructural).
        """
        stmt = select(Reminder).where(
            Reminder.user_id == self._user_id,
            Reminder.text == payload.text,
            Reminder.remind_at == payload.remind_at,
            Reminder.recurrence.is_not_distinct_from(payload.recurrence),
            # Uno cancelado o ya hecho no va a avisar.
            Reminder.status == ReminderStatus.PENDING,
        )
        return (await self._session.execute(stmt)).scalars().first()

    @staticmethod
    def _to_result(row: Reminder, *, remind_at: datetime | None = None) -> dict[str, object]:
        """Proyecta el ORM al dict serializable del wire (``ReminderOut``).

        ``id``, ``text``, ``remind_at``, ``status``, ``recurrence`` y ``series_id``, SIN
        ``user_id`` / ``created_at`` / ``updated_at``. ``remind_at`` reemplaza la fecha de la
        fila (una serie vista en otro día). ``model_dump(mode="json")`` deja todo
        JSON-safe (apto para el resultado de una tool, que se serializa con ``json.dumps``).
        """
        out = ReminderOut.model_validate(row)
        if remind_at is not None:
            out = out.model_copy(update={"remind_at": remind_at})
        return out.model_dump(mode="json")
