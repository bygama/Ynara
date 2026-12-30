"""Endpoints HTTP del chat: ``POST /v1/chat`` y ``POST /v1/chat/stream``.

Capa FINA: resuelve el ciclo de vida de la ``ChatSession`` (``resolve_chat_session``),
delega el trabajo transaccional del turno en ``ChatService`` (``app/services/chat.py``)
y serializa el resultado (``ChatHttpResponse`` o el stream SSE). El router se queda con
lo que es HTTP puro; el dominio (router LLM + persistencia de turnos + commit + enqueue
post-commit) vive en el service.

Decisiones de diseno M9 (criticadas adversarialmente, NO re-litigar):

(1) Orden transaccional (fix del bug de commit-temprano). El endpoint hace, en orden
    EXACTO: ``resolve_chat_session`` (flush, obtiene el id sin commit) ->
    ``ChatService.run_turn`` (``route()`` -> persistir turnos -> ``commit`` ->
    enqueue post-commit). ``route()`` no propaga los errores del modelo ni los de los
    embeddings de la busqueda de memoria (devuelve el turno degradado, salvo
    ``ModelNotServedError``: deploy roto), asi que commitear despues es seguro y evita
    ``ChatSession`` huerfanas. Ver el docstring de ``ChatService`` para el detalle.

(2) Sin historial multi-turno. ``route()`` arma ``messages`` desde cero (system + user
    actual) en cada request: NO usa turnos previos como contexto. Pero los turnos SI se
    persisten (USER + MODEL via ``ConversationTurnStore``, issue #209), como fuente que el
    worker episodico (``consolidate_session``) lee al cerrar la sesion. El ``sessions.id``
    es el ancla (FK de los turnos y de la episodica / ``source_session_id``).

(3) Aislamiento por usuario. El ``user_id`` sale del JWT (``CurrentUser``); una
    ``ChatSession`` de otro usuario o inexistente da 404 (sin oraculo de existencia ajena)
    y un ``mode`` distinto al de la sesion abierta da 409 (con ``mode: "auto"``, en
    cambio, abre otra sesion en el modo elegido, ADR-035 D5). Esa logica vive en
    ``resolve_chat_session`` (borde HTTP: levanta ``HTTPException``).

(4) ``actions`` defensivas. ``route()`` devuelve ``list[dict]`` crudo del tool loop;
    ``_to_http_actions`` valida cada item contra ``Action`` y descarta los malformados (no
    filtra basura al cliente, pero tampoco rompe la respuesta).

Mapeo de errores (decision #7): 422 validacion (Pydantic, automatico), 401 sin token /
token invalido (``get_current_user``), 404 sesion ajena/inexistente, 409 mode mismatch
o ``drop_last_turns`` sobre una sesion terminada (``{"detail": {"code": "session_ended"}}``)
o sobre un intercambio que no se puede reemplazar (``turn_not_replaceable``, ADR-038 D1),
429 rate-limit o tope diario, en plata o en tokens (``{"error": "daily_limit_reached"}``,
sin señal de crisis y antes de llamar al modelo), 200 + fallback ante un error del modelo o de los
embeddings de la memoria (``route()`` ya lo captura), 500 ante ``ModelNotServedError``
(deploy roto) o un bug no anticipado (Sentry ``before_send`` scrubea).

Streaming real (#598): ``POST /v1/chat/stream`` corre el MISMO turno que ``/chat``
(``ChatService.run_turn``, con el mismo commit al final) y emite, mientras pasa, el texto a
medida que el modelo lo escribe, el razonamiento y un ``step`` por tool. El wire y el ciclo
de vida (status HTTP antes del stream, commit antes del ``done``, corte del cliente) viven
en ``app/api/v1/_chat_stream.py``.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1._chat_stream import CHAT_SESSION_HEADER, stream_turn
from app.api.v1._http import daily_limit_reached, too_many_requests
from app.api.v1._sessions import (
    TURN_NOT_REPLACEABLE_CODE,
    TURN_NOT_REPLACEABLE_MESSAGE,
    SessionIdInUseError,
    find_or_reserve_session,
    has_ended,
    previous_session,
    resolve_chat_session,
)
from app.core.config import get_settings
from app.core.deps import (
    CurrentUser,
    DbSession,
    TokenStoreDep,
    get_embedder,
    get_llm_client,
    get_reranker,
)
from app.core.llm_protocol import (
    EmbeddingClientProtocol,
    LLMClientProtocol,
    RerankerProtocol,
)
from app.core.ratelimit import charge_chat_tool_writes, check_chat_rate_limit
from app.enums import Mode
from app.llm.crisis import detect_crisis
from app.llm.mode_classifier import DEFAULT_AUTO_MODE
from app.llm.schemas import ChatResponse
from app.llm.turn_events import TurnEvents
from app.llm.turn_phases import turn_phases
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.chat import AUTO_MODE, Action, ChatHttpRequest, ChatHttpResponse
from app.services.chat import ChatService, TurnNotReplaceableError, crisis_fallback
from app.services.plans import PlanLimits, effective_plan, plan_limits
from app.services.preferences import memory_paused
from app.services.usage import (
    LOCK_WAIT_SECONDS,
    DailyLimitCheck,
    TurnInProgressError,
    over_daily_limit,
    seconds_until_next_day,
)

router = APIRouter()

LlmClientDep = Annotated[LLMClientProtocol, Depends(get_llm_client)]
EmbedderDep = Annotated[EmbeddingClientProtocol, Depends(get_embedder)]
RerankerDep = Annotated[RerankerProtocol, Depends(get_reranker)]


# Tope de ítems de una lista (``events`` / ``tasks``) que viaja en el ``result`` de una
# action hacia el browser. El tool-loop ya acota lo que ve el MODELO (ver
# ``AGENT_LIST_RESULT_LIMIT`` en ``app/llm/tools``), pero el wire del cliente repite el cap
# como defensa en profundidad: ni una respuesta enorme ni un cambio futuro en el límite del
# loop inflan el payload del browser. El front (``MessageActions``) hoy no renderiza el
# contenido de la lista; el cap evita mandar toda la agenda igual.
_CLIENT_RESULT_LIST_LIMIT = 50

# Claves de ``result`` cuyo valor es una lista acotable antes de mandarla al cliente.
_RESULT_LIST_KEYS = ("events", "tasks")


async def _plan_limits(session: AsyncSession, user_id: UUID) -> PlanLimits:
    """Los topes del plan del usuario (ADR-043): los de siempre salvo que tenga Premium.

    Lee la fila por PK con ``session.get``: el turno la reusa del identity map
    (``_memory_paused`` y ``ChatService`` leen la misma). Sin fila, el plan gratuito.
    """
    user = await session.get(User, user_id)
    premium_until = user.premium_until if user is not None else None
    return plan_limits(effective_plan(premium_until, datetime.now(UTC)), get_settings())


async def _check_daily_limit(session: AsyncSession, user_id: UUID) -> DailyLimitCheck:
    """El chequeo del tope diario del usuario (en plata, o en tokens), con el lock tomado.

    Corre ANTES de resolver la sesión y de llamar al modelo. Lee Postgres (no Redis):
    un tope de gasto no puede ser fail-open. El lock (``over_daily_limit``) dura hasta
    el commit del turno: los turnos del mismo usuario quedan en serie. Si otro turno
    del mismo usuario no lo suelta a tiempo, 429 del rate-limit (el cliente reintenta
    tras ``Retry-After``). El ``now`` del resultado es el que recibe ``run_turn``.
    """
    try:
        limits = await _plan_limits(session, user_id)
        return await over_daily_limit(
            session,
            user_id=user_id,
            limit=limits.chat_token_limit,
            cost_limit_usd=limits.chat_cost_limit_usd,
        )
    except TurnInProgressError:
        raise too_many_requests(math.ceil(LOCK_WAIT_SECONDS)) from None


async def _memory_paused(session: AsyncSession, user_id: UUID) -> bool:
    """``True`` si la persona pausó la memoria (``preferences.memory_paused``, B9).

    El corte de la pausa vive acá y en las tools (``memory_registry``), no en
    ``app/memory/``: el turno se responde y se guarda igual, pero no se encola su
    consolidación y ``memory.add`` / ``memory.update`` responden «en pausa». El resumen al
    cerrar la sesión lo corta ``api/v1/sessions.py`` / ``workflows/session_idle_close.py``
    (y la tarea ``consolidate_session`` vuelve a mirar la pausa). Se lee
    recién antes de correr el turno (el tope diario y la crisis no la necesitan); es un
    SELECT por PK que el turno reusa del identity map (``ChatService`` lee la misma fila).
    """
    user = await session.get(User, user_id)
    return user is not None and memory_paused(user.preferences)


def _sanitize_result(result: object) -> dict[str, Any]:
    """Minimiza el ``result`` crudo de una tool antes de mandarlo al cliente (defensa en prof.).

    Mantiene el CONTRATO del wire (``result`` sigue trayendo el dict del dominio: el front lo
    consumirá a futuro, ver el TODO en ``MessageActions.tsx``) pero recorta las dos fugas
    concretas que la review marcó:

    - ``echo`` de un stub ``not_wired``: es el ``arguments`` del usuario reflejado tal cual
      (``not_wired_result`` lo mete en ``echo``). El front no lo usa; se descarta para no
      reenviar el input derivado del usuario en el payload del stub.
    - listas sin tope (``events`` / ``tasks`` de ``list_*``): se truncan a
      ``_CLIENT_RESULT_LIST_LIMIT`` ítems, así un usuario con miles de filas no infla el
      payload del browser aunque el límite del loop cambie.

    El resto del ``result`` (evento/tarea creados, ``error`` estructurado) pasa sin tocar.
    """
    if not isinstance(result, dict):
        return result if isinstance(result, dict) else {}
    sanitized = dict(result)
    # Stub not_wired: no reenviar el echo de los args del usuario.
    if sanitized.get("status") == "not_wired":
        sanitized.pop("echo", None)
    # Listas acotadas: cap defensivo del payload del cliente.
    for key in _RESULT_LIST_KEYS:
        value = sanitized.get(key)
        if isinstance(value, list) and len(value) > _CLIENT_RESULT_LIST_LIMIT:
            sanitized[key] = value[:_CLIENT_RESULT_LIST_LIMIT]
    return sanitized


def _to_http_actions(raw: list[dict]) -> list[Action]:
    """Convierte las actions crudas de ``route()`` en ``Action`` del wire (sanitizadas).

    El tool loop produce dicts ``{'id', 'name', 'arguments', 'result'}``; validamos cada
    item contra ``Action`` y descartamos los malformados (no se filtra basura al cliente).
    Conversion DEFENSIVA: un dict que no valide no debe tumbar toda la respuesta.

    Minimización del payload del cliente (defensa en profundidad, sin romper el contrato):
    el ``result`` pasa por ``_sanitize_result`` (descarta el ``echo`` del stub + acota listas
    grandes). ``arguments`` se mantiene (el contrato wire documentado lo lleva y el front lo
    consumirá), pero ya no es un vector de fuga ilimitado porque los args de las tools reales
    están acotados en sus schemas (``max_length`` en ``calendar.py`` / ``task.py``).
    """
    actions: list[Action] = []
    for item in raw:
        try:
            validated = Action.model_validate(item)
        except ValidationError:
            # Action malformada: se descarta silenciosamente (no se expone basura).
            continue
        actions.append(validated.model_copy(update={"result": _sanitize_result(validated.result)}))
    return actions


async def _run_turn(
    session: AsyncSession,
    service: ChatService,
    *,
    user_id: UUID,
    body: ChatHttpRequest,
    events: TurnEvents | None = None,
    on_session: Callable[[UUID], None] | None = None,
) -> tuple[ChatResponse, Mode] | JSONResponse:
    """Resuelve el modo y la sesión y corre el turno, con el protocolo de crisis primero.

    Devuelve la respuesta del turno y el modo que respondió (``mode`` del wire).

    El detector corre antes de ``resolve_chat_session`` (ADR-030 D7). Con señal, una
    sesión abierta en otro modo no da 409: con un modo explícito, el turno se escribe
    ahí, en su modo (la crisis queda en el modo vigente); con ``"auto"`` el modo es
    Bienestar sin llamar al clasificador (ADR-035 D3), salvo que el pedido reemplace
    mensajes de una sesión (``drop_last_turns`` o ``replace_stopped`` con
    ``session_id``): ahí se escribe en esa sesión, en su modo, como con un modo
    explícito, para que el reemplazo la toque. Tampoco da el 409 ``session_ended``
    de un ``drop_last_turns`` sobre una sesión terminada: el protocolo abre otra y sale
    igual (no hay modelo que pierda el historial). Si resolver la sesión falla
    (base caída, 404 de una sesión que no existe), se revierte y responde
    ``crisis_fallback``, sin log (cualquier rastro delata la crisis). Sin señal, el
    camino de siempre: los errores propagan como HTTP o 500.

    El tope diario va solo en la rama sin señal, antes de tocar la sesión y
    antes del clasificador (que también llama al modelo): devuelve el 429
    (``JSONResponse``) que el endpoint retorna tal cual. Con señal no se consulta: el
    turno de crisis no llama al modelo, y una persona en crisis que llegó al tope (o
    con la base caída) tiene que recibir igual el protocolo.

    Con ``"auto"`` (ADR-035), el modo lo elige ``ChatService.choose_mode`` con la pista
    del modo de la sesión que sigue el pedido, y un modo distinto al de la sesión
    abierta abre otra (D5) en vez del 409. Con ``MODE_CLASSIFIER_ENABLED`` apagado (D7;
    el default es prendido) no se clasifica: responde el modo de esa sesión o, sin sesión, Vida. La
    señal de crisis va a Bienestar con la opción prendida o apagada: el detector es por
    patrones, no es el clasificador. Con ``drop_last_turns > 0`` (o ``replace_stopped``) y
    ``session_id`` tampoco se clasifica: el turno reemplaza mensajes de esa sesión y
    sigue en su modo. Un ``replace_stopped`` que no encuentra esa pregunta no reemplaza
    nada: se resuelve como un mensaje nuevo. Tampoco se clasifica sobre una sesión abierta
    que tuvo una respuesta a una crisis, de cualquier modo: sigue en ese modo hasta que termina
    (``ChatService.crisis_holds``, ADR-038 D1). Si el modo elegido abre otra sesión en
    la misma conversación, el turno ve los últimos intercambios de la anterior
    (``carry_from``, D2).
    ``ChatService`` recibe el pedido con el modo ya resuelto.

    ``new_session_id`` (una charla nueva) vale como un ``session_id`` si esa sesión ya existe;
    si no, se crea con ese id. Si otro turno la está creando, el mismo 429 que una sesión
    ocupada; con señal de crisis no se espera y el protocolo abre otra sesión.

    ``events`` (solo ``/chat/stream``) llega a ``run_turn``; el turno de crisis no
    emite nada en vivo y el endpoint lo re-emite entero.

    ``on_session`` (solo ``/chat/stream``) recibe el id de la sesión apenas se resuelve,
    antes de correr el turno y de su primer evento: el stream lo manda en la cabecera
    del 200. Una crisis sin sesión resuelta (``crisis_fallback``) no lo llama.
    """
    auto = body.mode == AUTO_MODE
    if detect_crisis(body.text) is None:
        limit_check = await _check_daily_limit(session, user_id)
        if limit_check.reached:
            return daily_limit_reached(seconds_until_next_day(limit_check.now))
        session_id = body.session_id
        if body.new_session_id is not None:
            try:
                session_id = await find_or_reserve_session(
                    session, user_id=user_id, new_session_id=body.new_session_id
                )
            except SessionIdInUseError:
                raise too_many_requests(math.ceil(LOCK_WAIT_SECONDS)) from None
        previous: ChatSession | None = None
        # Si la sesión del pedido sigue abierta: se mira una sola vez por turno y lo usan
        # la retención de la crisis, la resolución de la sesión y lo que lleva un cambio
        # de modo (ADR-038).
        previous_open = False
        # Si el modo lo eligió el clasificador: un pedido repetido se vuelve a clasificar
        # y los modos sin agenda pueden pedir que lo repitan (ADR-038 D3).
        auto_routed = False
        replaces = body.replaces
        # Solo el clasificador puede decir que el mensaje es común; todo lo demás es
        # delicado y lo contesta el modelo base (ADR-044 D2). Vive solo en este turno.
        sensitive = True
        if isinstance(body.mode, Mode):
            mode = body.mode
        else:
            previous = await previous_session(session, user_id=user_id, session_id=session_id)
            previous_mode = previous.mode if previous is not None else None
            if previous is not None:
                previous_open = not await has_ended(session, previous, now=limit_check.now)
                if body.replace_stopped:
                    replaces = await service.has_stopped_question(previous, body.text)
            if replaces and previous is not None:
                # Reescribir (``drop_last_turns`` o ``replace_stopped``) sigue en el modo
                # de la sesión, sin clasificar: otro modo abriría otra sesión y el
                # borrado no tocaría nada. El mensaje siguiente sí se clasifica, salvo
                # que la crisis retenga.
                mode = previous.mode
                auto_routed = get_settings().mode_classifier_enabled and not (
                    await service.crisis_holds(previous, is_open=previous_open)
                )
            elif previous is not None and await service.crisis_holds(
                previous, is_open=previous_open
            ):
                # Después de una crisis, la conversación sigue en su modo hasta que
                # termina (ADR-038 D1), sin clasificar. Sin log: delataría la crisis.
                mode = previous.mode
            elif get_settings().mode_classifier_enabled:
                choice = await service.choose_mode(
                    body.text,
                    previous=previous,
                    previous_open=previous_open,
                    now=limit_check.now,
                )
                mode = choice.mode
                auto_routed = True
                sensitive = choice.sensitive
            else:
                # Clasificador apagado (ADR-035 D7): sin llamar al modelo, sigue el modo
                # de la sesión o, sin sesión, el default.
                mode = previous_mode or DEFAULT_AUTO_MODE
        chat_session = await resolve_chat_session(
            session,
            user_id=user_id,
            session_id=session_id,
            new_session_id=body.new_session_id,
            mode=mode,
            new_session_on_mode_change=auto,
            resume_only=replaces,
            ended=None if previous is None else not previous_open,
        )
        if on_session is not None:
            on_session(chat_session.id)
        turn_body = body.model_copy(update={"mode": mode})
        # Un cambio de modo de ``auto`` en la misma conversación abrió otra sesión: el
        # turno ve los últimos intercambios de la anterior (ADR-038 D2; el service decide
        # si corresponden).
        carry_from = (
            previous
            if previous is not None and previous_open and previous.id != chat_session.id
            else None
        )
        try:
            resp = await service.run_turn(
                chat_session,
                turn_body,
                now=limit_check.now,
                events=events,
                carry_from=carry_from,
                auto_routed=auto_routed,
                sensitive=sensitive,
                memory_paused=await _memory_paused(session, user_id),
            )
        except TurnNotReplaceableError:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": TURN_NOT_REPLACEABLE_CODE,
                    "message": TURN_NOT_REPLACEABLE_MESSAGE,
                },
            ) from None
        return resp, mode

    requested = body.mode if isinstance(body.mode, Mode) else Mode.BIENESTAR
    session_id, new_session_id = body.session_id, body.new_session_id
    try:
        if new_session_id is not None:
            try:
                session_id = await find_or_reserve_session(
                    session, user_id=user_id, new_session_id=new_session_id
                )
            except SessionIdInUseError:
                new_session_id = None
        # Un reemplazo sobre una sesión sigue en ella, también con ``"auto"``: otra sesión
        # dejaría el intercambio viejo donde estaba y el reemplazo no tocaría nada.
        in_place = not auto or (body.replaces and session_id is not None)
        chat_session = await resolve_chat_session(
            session,
            user_id=user_id,
            session_id=session_id,
            new_session_id=new_session_id,
            mode=requested,
            allow_mode_mismatch=in_place,
            new_session_on_mode_change=not in_place,
        )
        # Antes del turno: si la base falla al guardarlo, el ORM queda expirado.
        answered = chat_session.mode
        resolved_id = chat_session.id
    except Exception:
        with suppress(Exception):
            await session.rollback()
        return crisis_fallback(body.session_id), requested
    if on_session is not None:
        on_session(resolved_id)
    turn_body = body.model_copy(update={"mode": answered})
    return await service.crisis_turn(chat_session, turn_body), answered


@router.post("/chat", response_model=ChatHttpResponse, status_code=200)
async def chat(
    body: ChatHttpRequest,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    llm_client: LlmClientDep,
    embedder: EmbedderDep,
    reranker: RerankerDep,
) -> ChatHttpResponse | JSONResponse:
    """Procesa un turno de chat: resuelve la sesion, corre el turno y responde.

    Resuelve la ``ChatSession`` (``resolve_chat_session``), delega el trabajo
    transaccional (router + commit + enqueue) en ``ChatService.run_turn`` y arma la
    respuesta wire ``ChatHttpResponse``. actions defensivas (decision #4): se descartan
    las malformadas, no se filtra basura al cliente.

    Rate-limit (S4, P1 seguridad): bucket por ``user_id`` (del JWT ya autenticado), ANTES
    de tocar la DB. fail-open si Redis cae. 429 con ``Retry-After`` (mismo shape que
    ``auth.py``) si se cruza el techo de la ventana.

    Returns:
        ``ChatHttpResponse`` con el texto final, las ``actions`` ejecutadas (validadas),
        el ``session_id`` (UUID de la ``ChatSession``), el ``finish_reason`` del router y
        el ``mode`` que respondió.
    """
    if not await check_chat_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().chat_window_seconds)
    service = ChatService(
        session, user_id, llm_client=llm_client, embedder=embedder, reranker=reranker
    )
    # Los tramos del turno para la traza arrancan acá, antes del lock y del tope diario.
    with turn_phases():
        outcome = await _run_turn(session, service, user_id=user_id, body=body)
    if isinstance(outcome, JSONResponse):
        return outcome
    resp, mode = outcome
    # Cargar la presión de escrituras de tools al bucket del chat (amplificación de
    # escritura): cada action ejecutada suma 1 punto extra a la ventana del usuario, así un
    # turno que dispara muchas tools agota la ventana antes. Post-turno y best-effort: NO
    # rechaza ESTE turno (ya pasó el gate); afecta los siguientes.
    await charge_chat_tool_writes(store, user_id=str(user_id), writes=len(resp.actions))
    return ChatHttpResponse(
        text=resp.text,
        actions=_to_http_actions(resp.actions),
        # El id de la respuesta, no el del ORM: el turno de crisis responde aunque la
        # base haya fallado, y ahí el objeto quedó expirado.
        session_id=UUID(resp.session_id),
        finish_reason=resp.finish_reason,
        mode=mode,
    )


def _done_payload(resp: ChatResponse, mode: Mode) -> dict[str, Any]:
    """El ``data`` del evento ``done``: el análogo SSE de ``ChatHttpResponse``.

    Las ``actions`` pasan por la misma conversión defensiva que en ``/chat``. Coerción
    D4: ``finish_reason`` ``None`` -> ``"stop"``; ``"degraded"`` se preserva tal cual. El
    ``session_id`` es el de la respuesta, no el del ORM (ver ``/chat``). ``mode`` es el
    modo que respondió (ADR-035 D1), igual que en ``/chat``. ``memory_refs`` son los
    recuerdos que el turno tuvo a mano (B8): ``[{layer, ref}]``, solo referencias, nunca
    el texto; el cliente lo pide a ``GET /v1/memory/{layer}/{ref}`` al desplegar.
    """
    return {
        "session_id": resp.session_id,
        "actions": [a.model_dump(mode="json") for a in _to_http_actions(resp.actions)],
        "finish_reason": resp.finish_reason or "stop",
        "mode": mode.value,
        "memory_refs": [ref.model_dump(mode="json") for ref in resp.memory_refs],
    }


@router.post("/chat/stream")
async def chat_stream(
    body: ChatHttpRequest,
    session: DbSession,
    user_id: CurrentUser,
    store: TokenStoreDep,
    llm_client: LlmClientDep,
    embedder: EmbedderDep,
    reranker: RerankerDep,
) -> Response:
    """Corre el turno de chat y lo emite en vivo como stream SSE con eventos con nombre.

    Mismo turno que ``/chat`` (``_run_turn`` -> ``ChatService.run_turn``); la diferencia
    es el wire: en vez de un JSON ``ChatHttpResponse``, emite el stream SSE que consume
    ``packages/shared-schemas/src/sse.ts`` (contrato completo en
    ``app/api/v1/_chat_stream.py``)::

        event: reasoning   data: {"delta": "pensando..."}
        event: token       data: {"delta": "Hola"}
        event: step        data: {"tool": "calendar.create_event", "status": "running"}
        event: done        data: {"session_id": "...", "actions": [...],
                                  "finish_reason": "stop", "mode": "vida",
                                  "memory_refs": [{"layer": "semantic", "ref": "..."}]}

    Los ``token`` y los ``reasoning`` salen a medida que el modelo los escribe, en todas
    las vueltas del tool loop; los ``step``, cuando una tool arranca y termina (solo el
    nombre, nunca sus argumentos ni su resultado: regla #4a). ``''.join`` de los
    ``token`` es el texto del turno, el mismo que se guarda.

    Los errores de antes del primer evento (422 / 401 / 429 / 404 / 409, y un 500 por
    ``ModelNotServedError``) saltan como status HTTP, no como eventos. El ``done`` sale
    después del commit del turno; si el turno falla después del primer evento, el
    stream cierra con ``error`` y no se guarda nada. Si el cliente se va a mitad del
    stream, el turno termina y se guarda igual (``_chat_stream``, decisión (3)).

    ``CHAT_STREAM_LIVE=false`` apaga el streaming real: el turno corre entero antes de
    responder y el texto se re-emite troceado, como antes de #598.

    El 200 lleva en ``X-Chat-Session-Id`` el id de la sesión donde queda el turno, el
    mismo que traerá el ``done``: con ``"auto"`` o sin ``session_id`` el cliente no lo
    sabe de antemano, y si corta antes del ``done`` (el turno se guarda igual), es lo
    único que le dice qué reemplazar al mandar la pregunta de nuevo (#634).
    """
    # Rate-limit por user_id (S4, P1 seguridad), ANTES de tocar la DB: el 429 salta como
    # HTTP normal, igual que 401/404/409. fail-open si Redis cae. Mismo bucket que /chat.
    if not await check_chat_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().chat_window_seconds)
    service = ChatService(
        session, user_id, llm_client=llm_client, embedder=embedder, reranker=reranker
    )

    # Interruptor de operación: apagado, el turno no emite nada en vivo y ``stream_turn``
    # lo re-emite entero al terminar (el stream cosmético de ADR-024).
    live = get_settings().chat_stream_live
    # El modo que respondió (ADR-035 D1) para el ``done``; lo fija ``run`` al terminar
    # el turno, antes de que ``stream_turn`` arme el ``done``.
    answered: Mode | None = None
    # La sesión del turno, para la cabecera del 200; la fija ``_run_turn`` al resolverla,
    # antes del primer evento (``stream_turn`` responde recién con ese evento).
    resolved: UUID | None = None

    def on_session(session_id: UUID) -> None:
        nonlocal resolved
        resolved = session_id

    async def run(events: TurnEvents) -> ChatResponse | JSONResponse:
        nonlocal answered
        turn_events = events if live else None
        try:
            # Los tramos del turno para la traza arrancan acá, con el ``TurnEvents`` (el
            # origen de ``first_token_ms``), antes del lock y del tope diario.
            with turn_phases():
                outcome = await _run_turn(
                    session,
                    service,
                    user_id=user_id,
                    body=body,
                    events=turn_events,
                    on_session=on_session,
                )
        except Exception:
            # Antes del primer evento, el error sale como status HTTP y ``get_db``
            # revierte. Después, el error queda en el stream: se revierte acá.
            if events.started:
                with suppress(Exception):
                    await session.rollback()
            raise
        if isinstance(outcome, JSONResponse):
            return outcome
        resp, answered = outcome
        # Misma amplificación que /chat: cada action suma 1 punto a la ventana del
        # usuario. Post-turno, best-effort, antes del ``done``.
        await charge_chat_tool_writes(store, user_id=str(user_id), writes=len(resp.actions))
        return resp

    def done_payload(resp: ChatResponse) -> dict[str, Any]:
        if answered is None:  # ``run`` devolvió un ChatResponse: siempre fijó el modo
            raise RuntimeError("modo del turno sin resolver")
        return _done_payload(resp, answered)

    response = await stream_turn(run, done_payload=done_payload)
    if resolved is not None and isinstance(response, StreamingResponse):
        response.headers[CHAT_SESSION_HEADER] = str(resolved)
    return response
