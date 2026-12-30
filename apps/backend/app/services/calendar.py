"""Store por-request de la agenda del usuario (``calendar_events``, ADR-023).

Espejo de los stores operativos (``ConversationTurnStore``) y de memoria
(``SemanticMemoryStore``): el ``user_id`` se liga en el ``__init__`` y **todo**
query filtra por ``self._user_id`` (aislamiento estructural; el ``user_id`` nunca
viaja como argumento de método, así toda fila queda forzosamente atada al usuario
del store). A diferencia de la memoria, ``calendar_events`` NO está cifrada (es un
dominio operativo, no el moat sagrado): el ``content`` se guarda en claro.

Operaciones:

- ``create_event(payload)``: persiste un evento (``status=confirmed``, igual que
  ``POST /v1/events``) y devuelve un **dict serializable** (no el ORM): el id +
  los campos del wire. IDEMPOTENTE (ver abajo): un re-run de la pasada async del
  agente con el mismo evento NO duplica filas.
- ``list_events(from_dt, to_dt)``: lista los eventos del usuario que arrancan en
  ``[from_dt, to_dt)`` o ya estaban en curso, ordenados por ``start_at`` ASC, como dicts
  serializables. Una serie cuenta si alguna de sus fechas cae ahí, aunque haya empezado antes.
  Avisa si puede faltar algo.
- ``has_more_events(from_dt, to_dt)``: si después de esa ventana hay algo que no salió en ella.
- ``move_occurrence(event_id, occurrence_start, ...)``: saca una fecha de una serie y la deja
  como evento suelto en otra hora.
- ``list_range(from_dt, to_dt)`` / ``count_range(from_dt, to_dt)``: el rango de
  ``GET /v1/events?from=&to=`` — lo que se cruza con ``[from_dt, to_dt)`` más toda serie
  con ``recurrence`` no vacía que arranca antes de ``to_dt`` (la expansión es del cliente).

IDEMPOTENCIA (ADR-021, invariante de la pasada async): ``create_event`` deduplica
por la tupla natural ``(user_id, title, start_at, duration_min, recurrence, location,
all_day)``. Si ya existe un evento del usuario sin cancelar con esos valores, se devuelve el
existente en vez de INSERTAR otro. Esto vuelve la tool idempotente ante un reintento de Celery (la
pasada del agente vuelve a correr el mismo turno → vuelve a emitir el mismo
``calendar.create_event`` → no agenda el evento dos veces). El dedupe es la tupla
"semánticamente la misma cita"; dos citas legítimamente idénticas (mismo título,
inicio y duración) colapsan en una, que es el comportamiento deseado para un
re-anuncio del mismo plan conversado.

Solo hace ``flush`` (NO ``commit``): el commit lo da el caller (el
``worker_session`` de la pasada async al salir del bloque, o el fixture en tests),
en la misma transacción donde corre el tool loop.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import ValidationError
from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.recurrence import (
    MAX_SERIES,
    MAX_SERIES_COST,
    events_starts,
    local_wall,
    occurrences_between,
    series_cost,
)
from app.core.timezones import tz_or_app
from app.enums import EventSource, EventStatus
from app.models.calendar_event import CalendarEvent
from app.schemas.calendar_event import CalendarEventOut, EventCreate, EventPatch

# Topes de ``list_events``, que recibe la ventana del modelo: cuántas series mira, cuántos
# días de cada una y cuántas de sus fechas devuelve. La regla viaja igual en ``recurrence``.
_MAX_SERIES = 50
_SERIES_SPAN = timedelta(days=366)
_MAX_SERIES_DATES = 14

# ``recurrence`` puede ser NULL o un array vacío: ninguno de los dos es una serie.
_IS_SERIES = func.coalesce(func.cardinality(CalendarEvent.recurrence), 0) > 0


class RecurrenceNeedsTimeZoneError(ValueError):
    """Invariante ADR-023 violada sobre el estado MERGEADO de un evento.

    ``recurrence`` no vacía sin ``time_zone`` (la invariante que ``EventPatch`` no puede
    validar sola por ser parcial). Es un error de DOMINIO, NO HTTP: lo lanza
    ``CalendarEventStore.update_event`` y el router (``app/api/v1/events.py``) lo mapea a
    un 422 — así el store framework-free no necesita conocer ``HTTPException``.
    """


class EventReadOnlyError(Exception):
    """El evento viene de Google Calendar (``source = google``) y en Ynara es de solo lectura.

    Error de DOMINIO, NO HTTP (ADR-041 D4): lo lanzan ``update_event``, ``delete_event`` y
    ``move_occurrence``; el router lo mapea a 409 ``event_read_only`` y las tools del agente, a
    un ``tool_error``.
    """


class OccurrenceNotFoundError(Exception):
    """La fecha no es de la serie: no cae ahí, ya está salteada o el evento no se repite."""


class RecurrenceTooLongError(Exception):
    """Con una fecha salteada más, ``recurrence`` pasa los topes de crear y editar."""


def _skip_line(event: CalendarEvent, at: datetime) -> str:
    """El ``EXDATE`` que saltea la fecha de la serie que empieza en ``at``.

    Mismo formato que el de la web al borrar una sola fecha. Uno de día completo se busca y se
    saltea por día, en el huso del evento; los demás, al segundo.

    Raises:
        OccurrenceNotFoundError: esa fecha no está en la serie. También si la regla no se sabe
            evaluar: un ``EXDATE`` no la sacaría de la agenda y quedaría repetida.
    """
    if not event.recurrence:
        raise OccurrenceNotFoundError
    zone = ZoneInfo(tz_or_app(event.time_zone))
    try:
        if event.all_day:
            day = local_wall(at, zone.key).date()
            from_dt = datetime.combine(day, time(), tzinfo=zone)
            to_dt = datetime.combine(day + timedelta(days=1), time(), tzinfo=zone)
            line = f"EXDATE;VALUE=DATE:{day:%Y%m%d}"
        else:
            from_dt = at.astimezone(UTC).replace(microsecond=0)
            to_dt = from_dt + timedelta(seconds=1)
            line = f"EXDATE:{from_dt:%Y%m%dT%H%M%SZ}"
        found = occurrences_between(
            event.recurrence, event.start_at, tz=zone.key, from_dt=from_dt, to_dt=to_dt
        )
    except (ValueError, OverflowError):
        raise OccurrenceNotFoundError from None
    # Un ``EXDATE`` va al segundo: no sacaría una primera fecha guardada con fracción.
    if not found or (not event.all_day and any(date.microsecond for date in found)):
        raise OccurrenceNotFoundError
    return line


# Cuántos eventos de día completo que empezaron antes de la ventana se miran por búsqueda.
_MAX_WHOLE_DAYS = 200


def _iso(at: datetime) -> str:
    """``at`` en UTC con el mismo formato que ``start_at`` en ``CalendarEventOut``."""
    return at.astimezone(UTC).isoformat().replace("+00:00", "Z")


# Lo que hace falta de una serie para expandirla: comienzo, líneas, huso, duración y si es de
# día completo. Sin la fila del ORM, que no se puede tocar desde otro hilo.
_Series = tuple[datetime, list[str], str | None, timedelta, bool]


def _series_data(rows: list[CalendarEvent]) -> list[_Series]:
    return [
        (
            row.start_at,
            list(row.recurrence or ()),
            row.time_zone,
            timedelta(minutes=row.duration_min),
            row.all_day,
        )
        for row in rows
    ]


def _in_progress(
    start_at: datetime, duration: timedelta, zone: str | None, all_day: bool, at: datetime
) -> bool:
    """Si lo que arrancó en ``start_at``, antes de ``at``, todavía no terminó.

    El de día completo ocupa días enteros de su huso, como en la web, aunque se haya guardado
    con hora: termina a la medianoche.
    """
    if not all_day:
        return at - start_at < duration
    tz, day = ZoneInfo(tz_or_app(zone)), timedelta(days=1)
    days = max(1, (duration + day / 2) // day)
    return (at.astimezone(tz).date() - start_at.astimezone(tz).date()).days < days


def _series_starts(
    series: _Series, from_dt: datetime, to_dt: datetime
) -> tuple[list[datetime], bool]:
    """Las fechas de una serie en la ventana, hasta ``_SERIES_SPAN`` desde la primera posible.

    Y si son todas: no lo son si la regla no se sabe evaluar (cuenta solo su primera fecha) ni
    si la ventana se acortó, salvo que ya haya más de las que se muestran (``more_dates``).
    """
    start_at, lines, zone, *_ = series
    first = max(from_dt, start_at)
    if first >= to_dt:
        return [], True
    short = to_dt - first > _SERIES_SPAN
    try:
        found = occurrences_between(
            lines,
            start_at,
            tz=tz_or_app(zone),
            from_dt=first,
            to_dt=first + _SERIES_SPAN if short else to_dt,
        )
    except (ValueError, OverflowError):
        return [start_at] if start_at >= from_dt else [], False
    return found, not short or len(found) > _MAX_SERIES_DATES


def _series_in_window(
    series: _Series, from_dt: datetime, to_dt: datetime
) -> tuple[list[datetime], bool]:
    """``_series_starts`` y, si ninguna fecha arranca en la ventana, la que ya estaba en curso."""
    starts, complete = _series_starts(series, from_dt, to_dt)
    start_at, _, zone, duration, all_day = series
    if starts or start_at >= from_dt:
        return starts, complete
    # Dos días de más: el de día completo puede durar más que ``duration``, y restar sigue el
    # reloj del huso y puede errarle por una hora.
    margin = timedelta(days=2)
    length = min(duration + margin, _SERIES_SPAN)
    since = start_at if from_dt - start_at < length else from_dt - length
    before, _ = _series_starts(series, since, from_dt)
    ongoing = [at for at in before if _in_progress(at, duration, zone, all_day, from_dt)]
    return ongoing[-1:], complete


def _all_in_window(
    series: list[_Series], from_dt: datetime, to_dt: datetime
) -> list[tuple[list[datetime], bool]]:
    return [_series_in_window(one, from_dt, to_dt) for one in series]


def _some_only_later(series: list[_Series], from_dt: datetime, to_dt: datetime) -> bool:
    """Si alguna serie no sale en la ventana pero sí después."""
    return any(
        not _series_in_window(one, from_dt, to_dt)[0]
        and _series_starts(one, to_dt, datetime.max.replace(tzinfo=UTC))[0]
        for one in series
    )


def _overlaps(from_dt: datetime, to_dt: datetime) -> ColumnElement[bool]:
    """Arranca antes de ``to_dt`` y termina (``start_at + duration_min``) después de ``from_dt``."""
    ends_at = CalendarEvent.start_at + func.make_interval(0, 0, 0, 0, 0, CalendarEvent.duration_min)
    return and_(CalendarEvent.start_at < to_dt, ends_at > from_dt)


def _not_ended_before(at: datetime) -> ColumnElement[bool]:
    """Deja afuera la serie cuyo ``UNTIL`` ya pasó: no ocupa lugar en los topes.

    Con dos días de margen, por el huso y porque la última fecha puede seguir en curso. La que
    dura más de un día se mira igual, y también la que tiene una fecha suelta (``RDATE``), que
    puede caer después del final.
    """
    lines = func.upper(func.array_to_string(CalendarEvent.recurrence, " "))
    until = func.substring(lines, "UNTIL=([0-9]{8})")
    # El año mil evita restarle días a la primera fecha posible.
    day = (max(at, datetime(1000, 1, 3, tzinfo=UTC)) - timedelta(days=2)).astimezone(UTC)
    return or_(
        until.is_(None),
        until >= f"{day:%Y%m%d}",
        lines.contains("RDATE"),
        CalendarEvent.duration_min > 24 * 60,
    )


class CalendarEventStore:
    """Store por-request de ``calendar_events``, ligado a un ``user_id``.

    El ``user_id`` se liga en el constructor: todo query filtra por
    ``self._user_id`` (aislamiento estructural, igual que los stores de memoria y
    ``ConversationTurnStore``).
    """

    def __init__(self, session: AsyncSession, user_id: UUID) -> None:
        self._session = session
        self._user_id = user_id

    async def create_event(self, payload: EventCreate) -> dict[str, object]:
        """Persiste un evento del usuario (idempotente) y devuelve un dict serializable.

        El ``status`` arranca ``confirmed`` (igual que ``POST /v1/events``: no se
        acepta del payload). La invariante ADR-023 (``recurrence`` exige
        ``time_zone``) ya la valida ``EventCreate`` antes de llegar acá.

        IDEMPOTENCIA: si ya existe un evento del usuario con la misma tupla natural
        ``(title, start_at, duration_min, recurrence, location, all_day)``, se devuelve ESE
        evento (sin INSERTAR otro). Así un reintento de la pasada async del agente no agenda
        el mismo evento dos veces (ADR-021). Solo hace ``flush``: el commit lo da el caller.

        Returns:
            Dict serializable (JSON-safe) del evento: ``id`` + los campos del wire
            (``CalendarEventOut``), nunca el objeto ORM ni ``user_id`` interno, más
            ``created``: ``True`` solo si esta llamada insertó la fila. Con ``False``
            el evento ya existía y no es de este turno (un «deshacer» no lo borra).
        """
        existing = await self._find_duplicate(
            title=payload.title,
            start_at=payload.start_at,
            duration_min=payload.duration_min,
            recurrence=payload.recurrence,
            location=payload.location,
            all_day=payload.all_day,
        )
        if existing is not None:
            return {**self._to_result(existing), "created": False}

        event = CalendarEvent(
            user_id=self._user_id,
            title=payload.title,
            start_at=payload.start_at,
            duration_min=payload.duration_min,
            mode=payload.mode,
            status=EventStatus.CONFIRMED,
            location=payload.location,
            time_zone=payload.time_zone,
            all_day=payload.all_day,
            recurrence=payload.recurrence,
        )
        self._session.add(event)
        await self._session.flush()
        await self._session.refresh(event)
        return {**self._to_result(event), "created": True}

    async def list_events(
        self,
        from_dt: datetime,
        to_dt: datetime,
        *,
        limit: int | None = None,
        tz: str | None = None,
    ) -> tuple[list[dict[str, object]], bool]:
        """Lista los eventos del usuario que se cruzan con ``[from_dt, to_dt)``.

        Los que arrancan ahí y los que ya estaban en curso (un viaje de lunes a viernes, al
        preguntar por el miércoles), con el mismo cruce que ``list_range``, salvo que uno de
        día completo termina a la medianoche de su huso (``tz``, el de la persona, si no trae).
        Filtra por ``user_id`` y ordena por ``start_at`` ASC, igual que ``GET /v1/events``.
        Read-only (no muta nada).

        Una serie (``recurrence`` no vacía) va en una sola fila si alguna de sus fechas cae
        en la ventana: ``start_at`` es la primera de esas fechas, no el comienzo de la serie,
        y ``dates`` las trae si son más de una (con ``more_dates`` si hay más que
        ``_MAX_SERIES_DATES``). Si ninguna arranca ahí, va la que estaba en curso.

        ``limit`` es un tope opcional de filas. ``None`` (default) preserva el
        comportamiento del CRUD HTTP (sin tope). La superficie del agente
        (``AgentListEventsTool``) pasa un cap acotado (``AGENT_LIST_RESULT_LIMIT``) para no
        volcar miles de eventos (ventana de tiempo ancha) al context window del LLM ni al
        payload del turno. Los que estaban en curso entran solo si queda lugar.

        Returns:
            Lista de dicts serializables (``CalendarEventOut``), uno por evento, y si puede
            faltar algo: había más filas que ``limit`` o series que no se miraron enteras.
        """
        whole_day_before = and_(CalendarEvent.all_day.is_(True), CalendarEvent.start_at < from_dt)
        single = (
            select(CalendarEvent)
            .where(
                CalendarEvent.user_id == self._user_id,
                _overlaps(from_dt, to_dt),
                ~_IS_SERIES,
                ~whole_day_before,
            )
            .order_by((CalendarEvent.start_at < from_dt).asc(), CalendarEvent.start_at.asc())
        )
        if limit is not None:
            single = single.limit(limit + 1)
        rows = list((await self._session.execute(single)).scalars())
        # Los de día completo que empezaron antes van aparte, con su propio tope: cuándo terminan
        # se sabe recién acá, y los que ya terminaron no tienen que ocupar lugar. Con dos días de
        # margen.
        ends_at = CalendarEvent.start_at + func.make_interval(
            0, 0, 0, 2, 0, CalendarEvent.duration_min
        )
        whole_days = (
            select(CalendarEvent)
            .where(
                CalendarEvent.user_id == self._user_id,
                whole_day_before,
                ends_at > from_dt,
                ~_IS_SERIES,
            )
            .order_by(CalendarEvent.start_at.desc())
            .limit(_MAX_WHOLE_DAYS + 1)
        )
        before = list((await self._session.execute(whole_days)).scalars())
        rows += [
            row
            for row in before[:_MAX_WHOLE_DAYS]
            if _in_progress(
                row.start_at,
                timedelta(minutes=row.duration_min),
                row.time_zone or tz,
                True,
                from_dt,
            )
        ]
        found = [(row.start_at, self._to_result(row)) for row in rows]
        rows, cut = await self._series_before(from_dt, to_dt)
        cut = cut or len(before) > _MAX_WHOLE_DAYS
        in_window = await asyncio.to_thread(_all_in_window, _series_data(rows), from_dt, to_dt)
        for row, (starts, complete) in zip(rows, in_window, strict=True):
            cut = cut or not complete
            if not starts:
                continue
            dates = [_iso(at) for at in starts[:_MAX_SERIES_DATES]]
            result = {**self._to_result(row), "start_at": dates[0]}
            if len(dates) > 1:
                result["dates"] = dates
            if len(starts) > len(dates):
                result["more_dates"] = True
            found.append((starts[0], result))
        if limit is not None and len(found) > limit:
            cut = True
            found.sort(key=lambda pair: (pair[0] < from_dt, pair[0]))
            found = found[:limit]
        found.sort(key=lambda pair: pair[0])
        return [result for _, result in found], cut

    async def has_more_events(self, from_dt: datetime, to_dt: datetime) -> bool:
        """Si después de la ventana hay algún evento que no salió en ``list_events``.

        Una serie que ya salió, también si estaba en curso, no cuenta aunque siga; una que recién
        vuelve a caer después (el control de todos los 20), sí.
        """
        later = exists().where(
            CalendarEvent.user_id == self._user_id, CalendarEvent.start_at >= to_dt
        )
        if await self._session.scalar(select(later)):
            return True
        rows, _ = await self._series_before(from_dt, to_dt)
        return await asyncio.to_thread(_some_only_later, _series_data(rows), from_dt, to_dt)

    async def _series_before(
        self, from_dt: datetime, to_dt: datetime
    ) -> tuple[list[CalendarEvent], bool]:
        """Las series que empezaron antes de ``to_dt`` y no terminaron, las más nuevas primero.

        Hasta ``_MAX_SERIES`` y ``MAX_SERIES_COST`` entre todas: se expanden dentro de un turno
        de chat. La que no entra en el costo se saltea y se sigue con las demás. Devuelve también
        si alguna quedó afuera.
        """
        stmt = (
            select(CalendarEvent)
            .where(
                CalendarEvent.user_id == self._user_id,
                CalendarEvent.start_at < to_dt,
                _IS_SERIES,
                _not_ended_before(from_dt),
            )
            .order_by(CalendarEvent.start_at.desc())
            .limit(_MAX_SERIES + 1)
        )
        found = list((await self._session.execute(stmt)).scalars())
        rows = []
        cut = len(found) > _MAX_SERIES
        budget = MAX_SERIES_COST
        for row in found[:_MAX_SERIES]:
            cost = series_cost(row.start_at, row.recurrence or [], to_dt)
            if cost > budget:
                cut = True
                continue
            budget -= cost
            rows.append(row)
        return rows, cut

    # --- CRUD HTTP (GET/POST/PATCH/DELETE de /v1/events) ----------------------
    # A diferencia de create_event/list_events (superficie del AGENTE: dedup + ventana
    # de tiempo), estos métodos sirven el CRUD del dashboard: lista completa paginada,
    # alta NO idempotente (un usuario que crea explícitamente espera que se cree), y
    # get/update/delete por id con aislamiento por user (sin oráculo de existencia ajena).

    async def list_all(
        self, *, limit: int | None = None, offset: int = 0
    ) -> list[dict[str, object]]:
        """Lista TODOS los eventos del usuario (start_at ASC, id ASC) para ``GET /v1/events``.

        Filtra por ``user_id`` (aislamiento). Distinto de ``list_events`` (ventana de
        tiempo, agente): el CRUD HTTP lista el calendario completo del user.

        El desempate por ``id`` hace el orden total: sin él, dos eventos a la misma hora
        podían salir en cualquier orden y paginar con ``offset`` salteaba o repetía uno.
        ``limit`` ``None`` trae todo en una sola query (lo usa el export completo de la
        cuenta). El GET pasa siempre su ``limit``/``offset``.
        """
        stmt = (
            select(CalendarEvent)
            .where(CalendarEvent.user_id == self._user_id)
            .order_by(CalendarEvent.start_at.asc(), CalendarEvent.id.asc())
        )
        if limit is not None:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def list_range(
        self, from_dt: datetime, to_dt: datetime, *, limit: int, offset: int = 0
    ) -> list[dict[str, object]]:
        """Eventos del rango de ``GET /v1/events?from=&to=`` (start_at ASC, id ASC).

        Trae lo que se cruza con ``[from_dt, to_dt)`` (arranca en la ventana, o arrancó
        antes y todavía no terminó) y además toda serie (``recurrence`` no vacía) que
        arranca antes de ``to_dt``, aunque su primera ocurrencia sea
        anterior a ``from_dt``: la expande el cliente (ADR-023), así que tiene que
        llegarle la serie entera. Filtra por ``user_id`` (aislamiento). Mismo orden total
        que ``list_all`` para paginar sin saltear ni repetir. Read-only.
        """
        stmt = (
            select(CalendarEvent)
            .where(self._range_filter(from_dt, to_dt))
            .order_by(CalendarEvent.start_at.asc(), CalendarEvent.id.asc())
            .limit(limit)
        )
        if offset:
            stmt = stmt.offset(offset)
        rows = list((await self._session.execute(stmt)).scalars().all())
        return [self._to_result(row) for row in rows]

    async def list_starts(
        self, from_dt: datetime, to_dt: datetime, *, tz: str
    ) -> list[tuple[datetime, datetime, str]]:
        """``(inicio, fin, título)`` de lo que arranca en ``[from_dt, to_dt)``, en orden.

        Con cada fecha de una serie y sin los cancelados. ``tz`` es el huso de los eventos que
        no traen uno. Alimenta «Cómo te fue hoy» (``GET /v1/recap``). Read-only.

        Mira hasta ``MAX_SERIES`` filas, primero las que arrancan en el rango y después las
        series más nuevas, y las expande en otro hilo: evaluar reglas es puro cálculo y
        frenaría a todas las cuentas.
        """
        result = await self._session.execute(
            select(
                CalendarEvent.start_at,
                CalendarEvent.duration_min,
                CalendarEvent.title,
                CalendarEvent.recurrence,
                CalendarEvent.time_zone,
            )
            .where(
                CalendarEvent.user_id == self._user_id,
                CalendarEvent.start_at < to_dt,
                or_(
                    CalendarEvent.start_at >= from_dt,
                    func.cardinality(CalendarEvent.recurrence) > 0,
                ),
                CalendarEvent.status != EventStatus.CANCELLED,
            )
            .order_by(CalendarEvent.start_at.desc(), CalendarEvent.id)
            .limit(MAX_SERIES)
        )
        rows = list(result)
        starts = await asyncio.to_thread(
            events_starts,
            [(start_at, recurrence, zone) for start_at, _, _, recurrence, zone in rows],
            tz=tz,
            from_dt=from_dt,
            to_dt=to_dt,
        )
        return sorted(
            (start, start + timedelta(minutes=duration_min), title)
            for (_, duration_min, title, _, _), found in zip(rows, starts, strict=True)
            for start in found
        )

    async def count_range(self, from_dt: datetime, to_dt: datetime) -> int:
        """Cuántos eventos devuelve el rango completo (mismo filtro que ``list_range``)."""
        stmt = (
            select(func.count())
            .select_from(CalendarEvent)
            .where(self._range_filter(from_dt, to_dt))
        )
        return (await self._session.execute(stmt)).scalar_one()

    def _range_filter(self, from_dt: datetime, to_dt: datetime) -> ColumnElement[bool]:
        """El ``WHERE`` del rango: del usuario, y que se cruza con la ventana o es una serie.

        "Se cruza" es arrancar antes de ``to_dt`` y terminar (``start_at + duration_min``)
        después de ``from_dt``: incluye lo que arranca en la ventana y también lo que
        arrancó antes y sigue en curso (un viaje de tres días que empezó el domingo).
        "Serie" es ``recurrence`` con al menos una regla: un array vacío (``{}``) no es
        una serie, igual que en la invariante ADR-023 (``if event.recurrence``).
        """
        is_series = and_(
            CalendarEvent.recurrence.is_not(None),
            func.cardinality(CalendarEvent.recurrence) > 0,
            CalendarEvent.start_at < to_dt,
        )
        return and_(
            CalendarEvent.user_id == self._user_id, or_(_overlaps(from_dt, to_dt), is_series)
        )

    async def add_event(self, payload: EventCreate) -> dict[str, object]:
        """Inserta SIEMPRE un evento nuevo (NO deduplica) — el alta de ``POST /v1/events``.

        Un usuario que crea explícitamente un evento espera que se cree, aunque sea
        idéntico a otro. Distinto de ``create_event``, que deduplica para la idempotencia
        de la pasada async del agente (ADR-021). ``status`` arranca ``confirmed``; la
        invariante ADR-023 ya la valida ``EventCreate``. Solo ``flush``; commit del router.
        """
        event = CalendarEvent(
            user_id=self._user_id,
            title=payload.title,
            start_at=payload.start_at,
            duration_min=payload.duration_min,
            mode=payload.mode,
            status=EventStatus.CONFIRMED,
            location=payload.location,
            time_zone=payload.time_zone,
            all_day=payload.all_day,
            recurrence=payload.recurrence,
            notes=payload.notes,
            meeting_url=payload.meeting_url,
        )
        self._session.add(event)
        await self._session.flush()
        await self._session.refresh(event)
        return self._to_result(event)

    async def get_event(self, event_id: UUID) -> dict[str, object] | None:
        """Un evento del usuario como dict serializable, o ``None`` si es ajeno/inexistente.

        Lo usan ``GET /v1/events/{id}`` y las tools del agente que editan o borran: el huso
        guardado del evento y lo borrado para contarlo en el chat. Filtra por
        ``self._user_id`` (aislamiento).
        """
        event = await self._get_owned(event_id)
        return None if event is None else self._to_result(event)

    async def update_event(
        self, event_id: UUID, updates: dict[str, object]
    ) -> dict[str, object] | None:
        """Update PARCIAL de un evento del usuario; ``None`` si ajeno/inexistente.

        Aplica solo los campos de ``updates`` (ya filtrados con ``exclude_unset`` por el
        router). Enforcea la invariante ADR-023 sobre el estado MERGEADO: si tras el patch
        queda con ``recurrence`` no vacía sin ``time_zone``, lanza
        ``RecurrenceNeedsTimeZoneError`` (el router → 422, sin commit). Un evento importado de
        Google lanza ``EventReadOnlyError`` (el router → 409). Solo ``flush``.
        """
        event = await self._get_owned(event_id)
        if event is None:
            return None
        if event.source == EventSource.GOOGLE:
            raise EventReadOnlyError
        for field, value in updates.items():
            setattr(event, field, value)
        if event.recurrence and not event.time_zone:
            raise RecurrenceNeedsTimeZoneError
        await self._session.flush()
        await self._session.refresh(event)
        return self._to_result(event)

    async def delete_event(self, event_id: UUID) -> bool:
        """Borra un evento del usuario; ``True`` si existía, ``False`` si ajeno/inexistente.

        Filtra por ``self._user_id`` (aislamiento): el router traduce ``False`` a un 404
        sin oráculo de existencia ajena. Solo ``flush``; el commit lo da el router.
        """
        event = await self._get_owned(event_id)
        if event is None:
            return False
        if event.source == EventSource.GOOGLE:
            raise EventReadOnlyError
        await self._session.delete(event)
        await self._session.flush()
        return True

    async def move_occurrence(
        self,
        event_id: UUID,
        occurrence_start: datetime,
        *,
        start_at: datetime,
        duration_min: int | None = None,
    ) -> tuple[dict[str, object], dict[str, object]] | None:
        """Pasa una fecha de una serie a un evento suelto; ``None`` si es ajeno/inexistente.

        La serie suma un ``EXDATE`` y el evento copia sus datos, con la hora nueva. Con la fila
        bloqueada hasta el commit: el segundo de dos pedidos iguales ya encuentra la fecha
        salteada. Solo ``flush``.

        Returns:
            La serie y el evento suelto, como dicts serializables.

        Raises:
            EventReadOnlyError: es de Google Calendar.
            OccurrenceNotFoundError: esa fecha no está en la serie.
            RecurrenceTooLongError: la serie no admite otra fecha salteada.
        """
        series = await self._get_owned(event_id, lock=True)
        if series is None:
            return None
        if series.source == EventSource.GOOGLE:
            raise EventReadOnlyError
        line = _skip_line(series, occurrence_start)
        try:
            series.recurrence = EventPatch(recurrence=[*(series.recurrence or []), line]).recurrence
        except ValidationError:
            raise RecurrenceTooLongError from None
        event = CalendarEvent(
            user_id=self._user_id,
            title=series.title,
            start_at=start_at,
            duration_min=duration_min or series.duration_min,
            mode=series.mode,
            status=series.status,
            location=series.location,
            time_zone=series.time_zone,
            all_day=series.all_day,
            notes=series.notes,
            meeting_url=series.meeting_url,
        )
        self._session.add(event)
        await self._session.flush()
        await self._session.refresh(series)
        await self._session.refresh(event)
        return self._to_result(series), self._to_result(event)

    async def _get_owned(self, event_id: UUID, *, lock: bool = False) -> CalendarEvent | None:
        """Devuelve el evento del usuario por id, o ``None`` si no existe / es ajeno.

        Filtra por ``self._user_id`` (aislamiento estructural): un evento de otro usuario
        es indistinguible de uno inexistente (sin oráculo de existencia ajena). ``lock`` toma
        la fila hasta el fin de la transacción.
        """
        stmt = select(CalendarEvent).where(
            CalendarEvent.id == event_id, CalendarEvent.user_id == self._user_id
        )
        if lock:
            stmt = stmt.with_for_update()
        return (await self._session.execute(stmt)).scalars().first()

    async def _find_duplicate(
        self,
        *,
        title: str,
        start_at: datetime,
        duration_min: int,
        recurrence: list[str] | None,
        location: str | None,
        all_day: bool,
    ) -> CalendarEvent | None:
        """Devuelve un evento del usuario con la misma tupla natural, o ``None``.

        La tupla ``(user_id, title, start_at, duration_min, recurrence, location, all_day)``
        identifica "la misma cita conversada": el dedupe que vuelve idempotente a
        ``create_event`` ante un reintento de la pasada async (ADR-021). Filtra por
        ``self._user_id`` (aislamiento estructural): jamás matchea el evento de otro usuario.
        """
        stmt = select(CalendarEvent).where(
            CalendarEvent.user_id == self._user_id,
            CalendarEvent.title == title,
            CalendarEvent.start_at == start_at,
            CalendarEvent.duration_min == duration_min,
            CalendarEvent.recurrence.is_not_distinct_from(recurrence),
            CalendarEvent.location.is_not_distinct_from(location),
            CalendarEvent.all_day.is_(all_day),
            CalendarEvent.status != EventStatus.CANCELLED,
        )
        return (await self._session.execute(stmt)).scalars().first()

    @staticmethod
    def _to_result(row: CalendarEvent) -> dict[str, object]:
        """Proyecta el ORM al dict serializable del wire (``CalendarEventOut``).

        Devuelve el shape que ve el modelo / el caller: ``id`` + campos del evento,
        SIN ``user_id`` / ``created_at`` / ``updated_at`` (mismo contrato que
        ``CalendarEventOut``, que no los expone). ``model_dump(mode="json")`` deja
        todo JSON-safe (UUID → str, datetime → ISO), apto para el resultado de una
        tool (que se serializa con ``json.dumps`` en el tool loop).
        """
        return CalendarEventOut.model_validate(row).model_dump(mode="json")
