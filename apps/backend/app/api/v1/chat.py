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
o ``drop_last_turns`` sobre una sesion terminada (``{"detail": {"code": "session_ended"}}``),
429 rate-limit o tope diario de tokens (``{"error": "daily_limit_reached"}``, sin señal de
crisis y antes de llamar al modelo), 200 + fallback ante un error del modelo o de los
embeddings de la memoria (``route()`` ya lo captura), 500 ante ``ModelNotServedError``
(deploy roto) o un bug no anticipado (Sentry ``before_send`` scrubea).

Streaming (M9 Ola 3): ``POST /v1/chat/stream`` re-emite la MISMA respuesta del turno como
un stream SSE con eventos con nombre (``token`` / ``done`` / ``error``) que el parser de
``packages/shared-schemas/src/sse.ts`` consume. El trabajo transaccional (DB + commit, en
``ChatService.run_turn``) es identico a ``/chat`` y ocurre ENTERO antes de construir el
``StreamingResponse``; el generator solo serializa primitivos ya snapshoteados. Ver el
docstring de ``chat_stream`` para el porque de retornar un ``StreamingResponse`` explicito.
"""

from __future__ import annotations

import json
import math
from collections.abc import AsyncIterator
from contextlib import suppress
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1._http import daily_limit_reached, too_many_requests
from app.api.v1._sessions import previous_session_mode, resolve_chat_session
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
from app.schemas.chat import AUTO_MODE, Action, ChatHttpRequest, ChatHttpResponse
from app.services.chat import ChatService, crisis_fallback
from app.services.usage import (
    LOCK_WAIT_SECONDS,
    DailyLimitCheck,
    TurnInProgressError,
    over_daily_limit,
    seconds_until_next_day,
)

router = APIRouter()

# Tamano de ventana (en code-points) de cada chunk ``token`` del stream SSE. El texto se
# trocea en ventanas de N code-points; ``''.join(deltas)`` reconstruye ``resp.text``
# byte-a-byte (invariante dura del wire).
_TOKEN_CHUNK_SIZE = 6

# Codigo + mensaje del evento ``error`` (red de seguridad del generator). Neutro, sin PII
# ni detalle tecnico (regla #4): el message viaja al cliente.
_STREAM_ERROR_CODE = "stream_error"
_STREAM_ERROR_MESSAGE = "No se pudo completar la respuesta"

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


async def _check_daily_limit(session: AsyncSession, user_id: UUID) -> DailyLimitCheck:
    """El chequeo del tope diario de tokens del usuario, con el lock de su turno tomado.

    Corre ANTES de resolver la sesión y de llamar al modelo. Lee Postgres (no Redis):
    un tope de gasto no puede ser fail-open. El lock (``over_daily_limit``) dura hasta
    el commit del turno: los turnos del mismo usuario quedan en serie. Si otro turno
    del mismo usuario no lo suelta a tiempo, 429 del rate-limit (el cliente reintenta
    tras ``Retry-After``). El ``now`` del resultado es el que recibe ``run_turn``.
    """
    try:
        return await over_daily_limit(
            session, user_id=user_id, limit=get_settings().chat_daily_token_limit
        )
    except TurnInProgressError:
        raise too_many_requests(math.ceil(LOCK_WAIT_SECONDS)) from None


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
    session: AsyncSession, service: ChatService, *, user_id: UUID, body: ChatHttpRequest
) -> tuple[ChatResponse, Mode] | JSONResponse:
    """Resuelve el modo y la sesión y corre el turno, con el protocolo de crisis primero.

    Devuelve la respuesta del turno y el modo que respondió (``mode`` del wire).

    El detector corre antes de ``resolve_chat_session`` (ADR-030 D7). Con señal, una
    sesión abierta en otro modo no da 409: con un modo explícito, el turno se escribe
    ahí, en su modo (la crisis queda en el modo vigente); con ``"auto"`` el modo es
    Bienestar sin llamar al clasificador (ADR-035 D3). Tampoco da el 409 ``session_ended``
    de un ``drop_last_turns`` sobre una sesión terminada: el protocolo abre otra y sale
    igual (no hay modelo que pierda el historial). Si resolver la sesión falla
    (base caída, 404 de una sesión que no existe), se revierte y responde
    ``crisis_fallback``, sin log (cualquier rastro delata la crisis). Sin señal, el
    camino de siempre: los errores propagan como HTTP o 500.

    El tope diario de tokens va solo en la rama sin señal, antes de tocar la sesión y
    antes del clasificador (que también llama al modelo): devuelve el 429
    (``JSONResponse``) que el endpoint retorna tal cual. Con señal no se consulta: el
    turno de crisis no llama al modelo, y una persona en crisis que llegó al tope (o
    con la base caída) tiene que recibir igual el protocolo.

    Con ``"auto"`` (ADR-035), el modo lo elige ``ChatService.choose_mode`` con la pista
    del modo de la sesión que sigue el pedido, y un modo distinto al de la sesión
    abierta abre otra (D5) en vez del 409. Con ``MODE_CLASSIFIER_ENABLED`` apagado (el
    default, D7) no se clasifica: responde el modo de esa sesión o, sin sesión, Vida. La
    señal de crisis va a Bienestar con la opción prendida o apagada: el detector es por
    patrones, no es el clasificador. Con ``drop_last_turns > 0`` y ``session_id`` tampoco
    se clasifica: el turno reemplaza mensajes de esa sesión y sigue en su modo.
    ``ChatService`` recibe el pedido con el modo ya resuelto.
    """
    auto = body.mode == AUTO_MODE
    if detect_crisis(body.text) is None:
        limit_check = await _check_daily_limit(session, user_id)
        if limit_check.reached:
            return daily_limit_reached(seconds_until_next_day(limit_check.now))
        if isinstance(body.mode, Mode):
            mode = body.mode
        else:
            previous = await previous_session_mode(
                session, user_id=user_id, session_id=body.session_id
            )
            if body.drop_last_turns > 0 and previous is not None:
                # Reescribir (``drop_last_turns``) sigue en el modo de la sesión, sin
                # clasificar: otro modo abriría otra sesión y el borrado no tocaría nada.
                mode = previous
            elif get_settings().mode_classifier_enabled:
                choice = await service.choose_mode(
                    body.text, previous_mode=previous, now=limit_check.now
                )
                mode = choice.mode
            else:
                # Clasificador apagado (ADR-035 D7): sin llamar al modelo, sigue el modo
                # de la sesión o, sin sesión, el default.
                mode = previous or DEFAULT_AUTO_MODE
        chat_session = await resolve_chat_session(
            session,
            user_id=user_id,
            session_id=body.session_id,
            mode=mode,
            new_session_on_mode_change=auto,
            resume_only=body.drop_last_turns > 0,
        )
        turn_body = body.model_copy(update={"mode": mode})
        return await service.run_turn(chat_session, turn_body, now=limit_check.now), mode

    requested = body.mode if isinstance(body.mode, Mode) else Mode.BIENESTAR
    try:
        chat_session = await resolve_chat_session(
            session,
            user_id=user_id,
            session_id=body.session_id,
            mode=requested,
            allow_mode_mismatch=not auto,
            new_session_on_mode_change=auto,
        )
        # Antes del turno: si la base falla al guardarlo, el ORM queda expirado.
        answered = chat_session.mode
    except Exception:
        with suppress(Exception):
            await session.rollback()
        return crisis_fallback(body.session_id), requested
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


def _sse_event(name: str, payload: dict[str, Any]) -> str:
    """Serializa un evento SSE con nombre al wire que consume ``sse.ts``.

    Formato: ``event: <name>\\ndata: <json>\\n\\n``. El ``data`` SIEMPRE pasa por
    ``json.dumps(ensure_ascii=False)``: un ``'\\n'`` crudo dentro del payload partiria el
    bloque SSE (el separador de bloques es ``'\\n\\n'``), asi que nunca se interpola texto
    crudo. El doble ``'\\n\\n'`` final cierra el bloque.
    """
    return f"event: {name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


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
    """Re-emite el turno de chat como stream SSE con eventos con nombre.

    Mismo contrato de turno que ``/chat`` (mismo ``ChatService.run_turn``); la diferencia
    es el wire: en vez de un JSON ``ChatHttpResponse``, emite el stream SSE que consume
    ``packages/shared-schemas/src/sse.ts``::

        event: reasoning
        data: {"delta": "pensando..."}

        event: token
        data: {"delta": "Hola"}

        event: done
        data: {"session_id": "...", "actions": [...], "finish_reason": "stop",
               "mode": "vida"}

    ORDEN del wire: primero N eventos ``reasoning`` (el canal de razonamiento separado,
    re-troceado por ``_TOKEN_CHUNK_SIZE``), DESPUES los ``token``, despues ``done``. Los
    ``reasoning`` se emiten SOLO si hubo razonamiento no vacio y el turno NO degrado
    (espeja el evento ``reasoning`` del admin playground). DISPLAY-ONLY: el toggle de
    mostrar/ocultar el razonamiento es 100% del front; el backend siempre lo emite si
    existe.

    Diseno (NO re-litigar):

    (1) Orden: TODO el trabajo transaccional (DB + commit, en ``run_turn``) ocurre ANTES
        de construir el ``StreamingResponse``. Si algo falla aca (incluido el ``commit``),
        la excepcion propaga ANTES de devolver la response -> ``get_db()`` hace rollback
        -> 500 limpio con 0 bytes SSE (el stream nunca arranco). Los errores de validacion
        / auth / sesion (422 / 401 / 404 / 409) saltan aca como HTTP normales, NO como
        eventos SSE: el cliente los ve como status codes, no como ``event: error``.

    (2) Snapshot de primitivos ANTES del generator. El closure del generator cierra SOLO
        sobre ``str`` / ``list[dict]`` ya serializados; NUNCA sobre ``chat_session`` ni
        atributos ORM. Despues del ``commit`` un acceso lazy a un atributo ORM podria
        disparar I/O sobre una sesion ya cerrada (lazy-load post-commit). Snapshotear los
        primitivos lo evita de raiz.

    (3) ``StreamingResponse`` EXPLICITO, no un endpoint async-gen ni ``EventSourceResponse``.
        NO convertir esto a SSE nativo de FastAPI: a partir de 0.136 FastAPI tiene su propio
        soporte SSE que cambiaria tanto el wire (formato de los eventos) como el lifecycle
        (cuando corre el generator vs cuando se cierra la sesion DB). Devolver el
        ``StreamingResponse`` a mano fija el contrato exacto que ``sse.ts`` espera; un
        refactor futuro NO debe 'modernizarlo'.

    Returns:
        ``StreamingResponse`` ``text/event-stream`` que emite N eventos ``token`` (ventanas
        de ``_TOKEN_CHUNK_SIZE`` code-points del texto) seguidos de un evento ``done``. Si
        el texto es vacio: 0 tokens + 1 done.
    """
    # (0) Rate-limit por user_id (S4, P1 seguridad), ANTES de tocar la DB: el 429 salta como
    #     HTTP normal (no como event: error SSE), igual que 401/404/409. fail-open si Redis
    #     cae. Mismo bucket que /chat.
    if not await check_chat_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(get_settings().chat_window_seconds)

    # (1) Resolver la sesion + mismo trabajo transaccional que /chat (en run_turn). Si algo
    #     falla aca (incl. commit) propaga ANTES del StreamingResponse -> get_db rollback ->
    #     500 limpio, 0 bytes SSE. 422/401/404/409 saltan aca como HTTP normales. Con
    #     senal de crisis no: el protocolo sale igual (``_run_turn``).
    service = ChatService(
        session, user_id, llm_client=llm_client, embedder=embedder, reranker=reranker
    )
    outcome = await _run_turn(session, service, user_id=user_id, body=body)
    if isinstance(outcome, JSONResponse):
        return outcome
    resp, mode = outcome

    # Cargar la presión de escrituras de tools al bucket del chat (misma amplificación que
    # /chat): cada action ejecutada suma 1 punto extra a la ventana. Post-turno, best-effort.
    await charge_chat_tool_writes(store, user_id=str(user_id), writes=len(resp.actions))

    # (2) SNAPSHOT de primitivos puros ANTES del generator. NUNCA se pasa chat_session ni
    #     atributos ORM al closure (evita lazy-load post-commit).
    text: str = resp.text
    # Razonamiento del turno (canal ``reasoning`` separado, acumulado por el tool loop). Se
    # re-trocea como eventos SSE ``reasoning`` ANTES de los ``token`` (mismo camino post-hoc
    # que el texto). DISPLAY-ONLY: el toggle de mostrar/ocultar es 100% del front; el backend
    # siempre emite el reasoning si existe. ``resp.reasoning`` puede ser None -> "".
    reasoning_text: str = resp.reasoning or ""
    # El de la respuesta, no el del ORM (ver /chat).
    session_id_str: str = resp.session_id
    actions_payload: list[dict[str, Any]] = [
        a.model_dump(mode="json") for a in _to_http_actions(resp.actions)
    ]
    # Coercion D4: finish_reason None -> 'stop'; 'degraded' se preserva tal cual.
    finish_reason: str = resp.finish_reason or "stop"
    done_payload: dict[str, Any] = {
        "session_id": session_id_str,
        "actions": actions_payload,
        "finish_reason": finish_reason,
        # El modo que respondió (ADR-035 D1), igual que en /chat.
        "mode": mode.value,
    }

    # (3) Generator: cierra SOLO sobre str / list[dict] ya serializados. El try/except es una
    #     red de seguridad (regla #4, sin PII); en la practica improbable porque todo el
    #     payload esta pre-serializado.
    async def _gen() -> AsyncIterator[str]:
        try:
            # Eventos ``reasoning`` PRIMERO (troceados igual que los token, por
            # _TOKEN_CHUNK_SIZE), solo si hay razonamiento no vacio Y el turno NO degrado
            # (un turno degradado no surfacea razonamiento; ademas route() ya deja
            # reasoning=None ahi). Espeja el evento ``reasoning`` del admin playground.
            if reasoning_text and finish_reason != "degraded":
                for i in range(0, len(reasoning_text), _TOKEN_CHUNK_SIZE):
                    yield _sse_event(
                        "reasoning", {"delta": reasoning_text[i : i + _TOKEN_CHUNK_SIZE]}
                    )
            for i in range(0, len(text), _TOKEN_CHUNK_SIZE):
                yield _sse_event("token", {"delta": text[i : i + _TOKEN_CHUNK_SIZE]})
            # text vacio -> el for no itera -> 0 tokens (D7). Igual se emite done.
            yield _sse_event("done", done_payload)
        except Exception:  # red de seguridad; todo esta pre-serializado.
            yield _sse_event(
                "error",
                {"code": _STREAM_ERROR_CODE, "message": _STREAM_ERROR_MESSAGE},
            )

    # (4) RETORNAR StreamingResponse explicito (NO async-gen endpoint, NO EventSourceResponse):
    #     fija el wire + lifecycle que espera sse.ts.
    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
