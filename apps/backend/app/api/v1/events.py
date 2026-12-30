"""CRUD del dominio **Agenda** (ADR-023): ``GET``/``POST``/``PATCH``/``DELETE``
sobre ``/v1/events``.

El front (web + mobile) ya consume estos endpoints contra mocks
(``packages/core/src/features/agenda/api.ts``); acá se vuelven reales. El contrato
del wire vive en ``packages/shared-schemas/src/agenda.ts`` y lo espejan los
schemas ``app/schemas/calendar_event.py`` ("Pydantic gana, Zod sigue").

Las rutas comparten el MISMO aislamiento por usuario: el ``user_id`` sale del
JWT (``CurrentUser``) y todo query filtra por él. Las mutaciones commitean.

Decisiones de diseño (mismas que ``sessions.py``, NO re-litigar):

(1) Aislamiento sin oráculo. Un evento inexistente y un evento de otro usuario dan
    el MISMO 404 (mismo status + mismo ``detail``) al pedirlo, editarlo o borrarlo; nunca
    se revela la existencia de un evento ajeno. El ``GET /events`` lista SOLO los
    del user (``WHERE user_id == current``) y su ``total`` es el conteo del user.

(2) Orden ``start_at ASC`` (el más próximo primero): el front pinta el día/semana
    de arriba hacia abajo. ``start_at`` siempre existe (``nullable=False``). El ``GET``
    acepta un rango ``?from=&to=`` (Agenda por semanas): lo que se cruza con el rango
    (también lo que arrancó antes y sigue en curso) más las series con ``recurrence``
    que arrancan antes de ``to``.

(3) ``status`` arranca ``confirmed`` en el create (no se acepta del body). El
    ``EventCreate`` NO trae ``status``; el server lo fija.

(4) Invariante ADR-023 (``recurrence`` exige ``time_zone``). En el ``POST`` la
    enforcea el schema (``EventCreate``). En el ``PATCH`` la enforcea ESTE router
    sobre el estado MERGEADO (la fila ya guardada + el patch): el ``EventPatch`` es
    parcial y no re-valida, pero el evento resultante DEBE satisfacerla → 422 si no.
    NO se expande recurrencia server-side (fase posterior): se guarda como array de
    texto y se devuelve tal cual.

(5) Rate-limit por user_id ANTES de tocar la DB (fail-open). Las rutas comparten
    UN bucket por ``user_id`` (mismo patrón que ``/v1/sessions``): el guard 429 corre
    ANTES de cualquier query, así un usuario throttleado no consume conexiones del
    pool. fail-OPEN si Redis cae (``incr_with_ttl`` => 0 => permite). 429 con
    ``Retry-After`` + ``detail`` neutro (regla #4).

(6) Mirror sin nada de más. ``CalendarEventOut`` NO expone ``user_id`` /
    ``created_at`` / ``updated_at`` (el contrato del front no los declara); el
    envelope ``EventsResponse`` (``items`` + ``total``) vive en
    ``app/schemas/calendar_event_api.py`` (no sagrado).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import func, select

from app.api.v1._http import too_many_requests
from app.core.config import get_settings
from app.core.deps import CurrentUser, DbSession, TokenStoreDep
from app.core.ratelimit import check_events_rate_limit
from app.models.calendar_event import CalendarEvent
from app.schemas.calendar_event import CalendarEventOut, EventCreate, EventPatch, OccurrenceMove
from app.schemas.calendar_event_api import EventsResponse, OccurrenceMoved
from app.services.calendar import (
    CalendarEventStore,
    EventReadOnlyError,
    OccurrenceNotFoundError,
    RecurrenceNeedsTimeZoneError,
    RecurrenceTooLongError,
)

router = APIRouter()

# Default + cap de la paginación de ``GET /v1/events`` (mismo criterio que
# ``/v1/tasks``: default generoso porque el front pinta la agenda entera, el cap
# solo acota el caso patológico de la query sin tope).
_LIMIT_DEFAULT = 100
_LIMIT_MAX = 200

# Detail ÚNICO del 404 de un evento por id: ajeno e inexistente comparten
# exactamente este mensaje (sin oráculo de existencia ajena).
_NOT_FOUND_DETAIL = "evento no encontrado"

# Detail del 422 de la invariante ADR-023 sobre el estado mergeado de un PATCH.
_RECURRENCE_TZ_DETAIL = "time_zone es obligatorio en eventos con recurrence."

# Detail del 422 de mover una fecha de una serie que ya no admite otra salteada.
_RECURRENCE_TOO_LONG_DETAIL = "recurrence es demasiado larga."

# Detail del 422 del rango de ``GET /v1/events`` (``from``/``to`` sueltos, sin huso o
# al revés).
_RANGE_DETAIL = "from y to van juntos, con huso horario, y from tiene que ser anterior a to."


def _read_only() -> HTTPException:
    """409 al cambiar o borrar un evento importado de Google (ADR-041 D4)."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": "event_read_only",
            "message": "Este evento viene de Google Calendar y no se puede editar ni borrar acá.",
        },
    )


def _range_error() -> HTTPException:
    """422 del rango de ``GET /v1/events``: neutro, sin ecoar los valores (regla #4)."""
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=_RANGE_DETAIL)


@router.get("/events", response_model=EventsResponse, status_code=200)
async def list_events(
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    limit: Annotated[int, Query(ge=1, le=_LIMIT_MAX)] = _LIMIT_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
    from_dt: Annotated[datetime | None, Query(alias="from")] = None,
    to_dt: Annotated[datetime | None, Query(alias="to")] = None,
) -> EventsResponse:
    """Lista los eventos del usuario, ordenados por ``start_at`` ASC.

    - AISLAMIENTO: ``WHERE user_id == current`` en el SELECT y en el COUNT; solo
      los eventos del user, y ``total`` es el conteo COMPLETO (del user o del rango)
      (no el largo de la página) para que el cliente pueda paginar.
    - Orden ``start_at ASC`` (el más próximo primero, decisión #2).
    - Rango opcional ``?from=&to=`` (ISO 8601 con huso; el ``+`` del offset va
      escapado como ``%2B``): lo que se cruza con ``[from, to)`` (arranca antes de ``to``
      y termina después de ``from``) más toda serie con ``recurrence`` que arranca antes
      de ``to`` (la expande el cliente). Van los dos o
      ninguno, con huso y ``from < to``; si no, 422. Sin rango, el listado completo de
      siempre.
    - Paginación (API-001): ``limit`` ∈ ``[1, 200]`` (default 100), ``offset`` ≥ 0;
      acota la query (antes traía TODOS los eventos sin tope). 422 fuera de rango.
      El front no manda estos params y recibe el default (backward-compatible: el
      shape ``items``/``total`` no cambia).
    - Solo lectura: un SELECT + un COUNT, sin mutar nada.
    - Rate-limit (decisión #5): bucket por ``user_id`` compartido con las demás rutas,
      ANTES de tocar la DB. fail-open si Redis cae. 429 + ``Retry-After`` al cruzar.

    Returns:
        ``EventsResponse`` con ``items`` (la página) + ``total`` (del user o del rango).
    """
    if (from_dt is None) != (to_dt is None):
        raise _range_error()
    if from_dt is not None and to_dt is not None:
        if from_dt.tzinfo is None or to_dt.tzinfo is None or from_dt >= to_dt:
            raise _range_error()
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)

    calendar = CalendarEventStore(session, user_id)
    if from_dt is not None and to_dt is not None:
        items = await calendar.list_range(from_dt, to_dt, limit=limit, offset=offset)
        range_total = await calendar.count_range(from_dt, to_dt)
        return EventsResponse(
            items=[CalendarEventOut.model_validate(item, strict=False) for item in items],
            total=range_total,
        )

    # Delega la query al store (igual que /tasks): el aislamiento por user_id y el orden
    # viven en CalendarEventStore. El COUNT del total queda inline (mismo patrón que tasks).
    items = await calendar.list_all(limit=limit, offset=offset)

    total = await session.scalar(
        select(func.count()).select_from(CalendarEvent).where(CalendarEvent.user_id == user_id)
    )

    # ``list_all`` devuelve dicts JSON-safe (``_to_result``); se re-hidratan con
    # ``strict=False`` (mismo criterio que /tasks: un str del wire no es instancia de
    # UUID/datetime/enum bajo el strict heredado de YnaraBaseModel).
    return EventsResponse(
        items=[CalendarEventOut.model_validate(item, strict=False) for item in items],
        total=total or 0,
    )


@router.post("/events", response_model=CalendarEventOut, status_code=201)
async def create_event(
    payload: EventCreate,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> CalendarEventOut:
    """Crea un evento del usuario y devuelve el ``CalendarEventOut`` (201).

    - El ``user_id`` sale del JWT (no del body); el ``status`` arranca
      ``confirmed`` (decisión #3).
    - La invariante ADR-023 (``recurrence`` exige ``time_zone``) la valida el
      schema ``EventCreate`` (un cuerpo que la viole da 422 antes de llegar acá).
    - Rate-limit (decisión #5): ANTES de tocar la DB. fail-open si Redis cae.
    - Commitea y devuelve el evento creado.

    Returns:
        ``CalendarEventOut`` del evento recién creado.
    """
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)
    # add_event INSERTA siempre (no deduplica, a diferencia de la tool del agente): un
    # POST explícito del usuario debe crear el evento. El status arranca confirmed dentro
    # del store; el commit lo da este router.
    created = await CalendarEventStore(session, user_id).add_event(payload)
    await session.commit()

    return CalendarEventOut.model_validate(created, strict=False)


@router.get("/events/{event_id}", response_model=CalendarEventOut, status_code=200)
async def get_event(
    event_id: UUID,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> CalendarEventOut:
    """Un evento del usuario por id: el de un enlace (``/agenda?evento=``) o un aviso.

    El listado está paginado, así que buscarlo ahí no alcanza con una agenda larga. Un evento
    inexistente o ajeno da el MISMO 404 (decisión #1); uno importado de Google se puede leer.
    Mismo rate-limit que las demás rutas, ANTES de tocar la DB.
    """
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)
    event = await CalendarEventStore(session, user_id).get_event(event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_NOT_FOUND_DETAIL)
    return CalendarEventOut.model_validate(event, strict=False)


@router.patch("/events/{event_id}", response_model=CalendarEventOut, status_code=200)
async def patch_event(
    event_id: UUID,
    payload: EventPatch,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> CalendarEventOut:
    """Update PARCIAL de un evento del usuario.

    - Busca el evento por id. Si no existe O pertenece a otro usuario -> 404 con el
      MISMO ``detail`` (sin oráculo de existencia ajena, decisión #1).
    - Aplica SOLO los campos enviados (``exclude_unset``): los demás quedan
      intactos. Un ``status``/``time_zone``/``recurrence`` enviados se pisan.
    - Invariante ADR-023 sobre el estado MERGEADO (decisión #4): si tras aplicar
      el patch el evento queda con ``recurrence`` no vacía y sin ``time_zone`` -> 422
      (y NO se commitea).
    - Rate-limit (decisión #5): ANTES de tocar la DB. fail-open si Redis cae.
    - Un evento importado de Google (``source = google``) es de solo lectura: 409
      ``event_read_only`` (ADR-041 D4), sin tocar nada.
    - Commitea y devuelve el evento actualizado.

    Returns:
        ``CalendarEventOut`` del evento actualizado.
    """
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)
    # update_event aplica el patch parcial y enforcea la invariante ADR-023 sobre el estado
    # MERGEADO: si queda con recurrence sin time_zone lanza el domain-error (mapeado acá a
    # 422, sin commit). None = evento inexistente O ajeno -> MISMO 404 (sin oráculo).
    try:
        updated = await CalendarEventStore(session, user_id).update_event(
            event_id, payload.model_dump(exclude_unset=True)
        )
    except RecurrenceNeedsTimeZoneError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=_RECURRENCE_TZ_DETAIL,
        ) from None
    except EventReadOnlyError:
        raise _read_only() from None

    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_NOT_FOUND_DETAIL,
        )

    await session.commit()

    return CalendarEventOut.model_validate(updated, strict=False)


@router.post("/events/{event_id}/occurrences/move", response_model=OccurrenceMoved, status_code=200)
async def move_occurrence(
    event_id: UUID,
    payload: OccurrenceMove,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> OccurrenceMoved:
    """Mueve una sola fecha de una serie: la serie la saltea y queda un evento suelto.

    - Las dos escrituras van en una transacción, con la fila de la serie bloqueada: dos pedidos
      a la vez por la misma fecha dejan un solo evento suelto, y el segundo da 409.
    - Un evento inexistente o ajeno da el MISMO 404 (decisión #1); uno de Google, 409
      ``event_read_only``; una fecha que no está en la serie, 409 ``occurrence_not_found``.
    - Rate-limit (decisión #5): ANTES de tocar la DB. fail-open si Redis cae.
    """
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)
    try:
        moved = await CalendarEventStore(session, user_id).move_occurrence(
            event_id,
            payload.occurrence_start,
            start_at=payload.start_at,
            duration_min=payload.duration_min,
        )
    except EventReadOnlyError:
        raise _read_only() from None
    except OccurrenceNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "occurrence_not_found",
                "message": "Esa fecha ya no está en este evento.",
            },
        ) from None
    except RecurrenceTooLongError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=_RECURRENCE_TOO_LONG_DETAIL,
        ) from None
    if moved is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_NOT_FOUND_DETAIL)

    await session.commit()

    series, event = moved
    return OccurrenceMoved(
        series=CalendarEventOut.model_validate(series, strict=False),
        event=CalendarEventOut.model_validate(event, strict=False),
    )


@router.delete("/events/{event_id}", status_code=204)
async def delete_event(
    event_id: UUID,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
) -> None:
    """Borra un evento del usuario (204, sin body).

    - Busca el evento por id. Si no existe O pertenece a otro usuario -> 404 con el
      MISMO ``detail`` (sin oráculo de existencia ajena, decisión #1).
    - Un evento importado de Google es de solo lectura: 409 ``event_read_only`` (ADR-041 D4).
    - Rate-limit (decisión #5): ANTES de tocar la DB. fail-open si Redis cae.
    - Commitea el borrado y devuelve 204 No Content.
    """
    if not await check_events_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().events_window_seconds)
    # delete_event filtra por user_id (aislamiento): False = evento inexistente O ajeno ->
    # MISMO 404 (sin oráculo de existencia ajena). El commit lo da este router.
    try:
        deleted = await CalendarEventStore(session, user_id).delete_event(event_id)
    except EventReadOnlyError:
        raise _read_only() from None
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_NOT_FOUND_DETAIL,
        )

    await session.commit()
