"""Router LLM: ensambla contexto de memoria + tool loop y devuelve la respuesta.

Decision: el modelo a usar viene de ``ynara.config.json[modes][...].model``.
Este archivo NO duplica esa configuracion: la carga en runtime via
``load_llm_config()`` (cacheado a nivel de modulo).

Reglas (M8 Ola 1 + Ola 2; enqueue movido en M10 Ola 0):
- ``conversacional`` solo lee memoria: ``tools_enabled=[]`` -> sin tool loop
  real, una sola vuelta al modelo. ``writes_memory=False``: el turno se consolida
  solo si la persona pidio recordar algo o contesta una oferta de recordarlo.
- ``agente`` lee memoria y puede llamar tools (calendar/reminder/memory).
  ``writes_memory=True``: el turno SE consolida en el worker Celery (no
  bloqueante, decision #2 ADR-010).
- ``route()`` ya NO encola: el ``consolidate_turn.delay()`` vive en el service
  (``ChatService.run_turn``), DESPUES del ``session.commit()`` (M10 Ola 0). El router
  solo ensambla contexto + tool loop y devuelve la respuesta; la decision de
  consolidar (``writes_memory`` o un pedido de recordar, y turno no-degradado) se
  evalua en el service.
- El router nunca acepta inputs sin sanear: ``request.mode`` es un ``Mode``
  validado por Pydantic; el ``session_id`` se trata como string opaco DENTRO del
  router (no lo parsea ni lo usa como FK), pero AGUAS ARRIBA es el
  ``ChatSession.id`` real (ver nota (a)).

Flujo de ``route()``:
1. Carga la config del modo (``mode_cfg``), su alias de modelo (``model_cfg``) y
   el ``context_tokens`` del alias desde ``ynara.config.json``.
2. Carga el system prompt estatico del modo (``load_prompt``, cacheado).
3. Construye el ``MemoryContext`` con SOLO los stores de las layers del modo
   y renderiza el bloque de contexto de memoria respetando un presupuesto de
   tokens (``context_tokens`` - estimacion(prompt + preambulo) -
   ``COMPLETION_RESERVE``). Si fallan los embeddings de esa busqueda, el turno
   degrada sin llamar al modelo (nota (c)). Con el bloque a la vista elige, una sola vez,
   el modelo del turno: la clave propia del modo o su alias (ADR-044 D2).
4. Arma el mensaje actual con el contexto del turno adelante (preambulo de fecha y
   hora y bloque de memoria, delimitados en ``<turn_context>``) y el texto de la
   persona despues (ADR-039 D1). El system es solo el prompt del modo,
   sin mutar el cacheado.
5. Arma ``messages = [system, *historial, user]`` con cortes de caché en el system y
   en el ultimo mensaje del historial (``build_turn_messages``): el prompt del modo,
   las tools y el historial forman un prefijo que el turno siguiente repite igual. Corre
   ``run_tool_loop`` con el modelo elegido en 3; el cliente de cada proveedor lo
   traduce a su id de modelo.
6. Devuelve un ``ChatResponse`` con el texto final, las ``actions`` ejecutadas
   y el ``session_id``. ``route()`` NO encola consolidacion: eso lo hace el
   endpoint despues del commit (M10 Ola 0; ver ``app.api.v1.chat``).

Decisiones de diseno documentadas (M8 Ola 1 + Ola 2):

(a) ``session_id`` opaco DENTRO del router. ``route()`` usa
    ``request.session_id`` si viene; si no, genera ``str(uuid4())``. El router NO
    lo parsea a ``UUID`` ni lo usa como FK: es un string que devuelve tal cual en
    el ``ChatResponse``. AGUAS ARRIBA (M9) el endpoint ya pasa
    ``str(ChatSession.id)`` real, y la consolidacion (M10 Ola 1) lo parsea y lo
    persiste como ``source_session_id`` (FK a ``sessions.id``) en el ADD
    semantic. La episodica sigue siendo trabajo aparte
    (``EpisodicMemory.session_id`` es FK NOT NULL a ``sessions.id``).

(b) Historial multi-turno implementado. ``route()`` recibe el param
    ``history`` (turnos previos descifrados, cargados por
    ``ChatService._load_history``) y los inyecta en ``messages`` recortados
    al presupuesto de tokens (``trim_history_to_budget``). Antes de M9 (nota
    histórica) el router armaba solo ``[system, user_actual]`` — ya no aplica.

(c) Captura de la familia ``LlmError`` con UNA excepcion. La llamada al modelo se
    envuelve en ``try/except``: ``route()`` degrada (``ChatResponse`` con
    ``finish_reason="degraded"``) ante los transitorios (``LlmTimeoutError``/
    ``LlmUnavailableError``/``LlmOverloadedError``), permanentes
    (``LlmBadRequestError``/``LlmContextOverflowError``/``LlmAuthError``/
    ``LlmProviderRejectedError``) y semanticos (``ToolParsingError``), logueando SOLO
    ``type(exc).__name__`` (regla #4) para no degradar a ciegas. La recuperacion de
    memoria va envuelta igual: las busquedas semantica y episodica embeddean el mensaje
    con el proveedor de embeddings ANTES de llamar al modelo, y un error de ese
    proveedor (429, timeout, 5xx, credencial, ``EmbeddingDimensionError``) degrada el
    turno con el MISMO fallback. No se sigue con el bloque de memoria vacio: en los
    modos que leen la memoria el modelo le diria al usuario que no tiene nada guardado.
    La UNICA excepcion es ``ModelNotServedError``: NO es degradacion del modelo sino una
    misconfiguracion de deploy (ningun backend del pool sirve el modelo del modo),
    asi que se RE-LANZA (500 + alerta) en vez de enmascararse como un turno
    degradado que el usuario veria como respuesta normal. El ``ResilientClient``
    degrada por su cuenta los transitorios (reintento y respaldo) y los rechazos
    del proveedor (credencial o 4xx propio: respaldo sin reintento), pero RE-LANZA
    los errores del request (``LlmBadRequestError``/``LlmContextOverflowError`` y
    ``ModelNotServedError``: sus ``REQUEST_ERRORS``); un ``OpenAICompatClient``
    pelado RE-LANZA todo, y el cliente de embeddings no reintenta ni degrada. Asi la
    promesa "``route()`` nunca propaga un error transitorio/permanente del modelo ni de
    los embeddings al caller" se cumple con cualquier cliente, y un deploy roto sigue
    siendo ruidoso.

(d) Encolado de consolidacion (Ola 2; movido en M10 Ola 0). El
    ``consolidate_turn.delay()`` ya NO vive en ``route()``: se movio al service
    (``ChatService.run_turn`` en ``app.services.chat``), DESPUES del ``session.commit()``,
    para que la ``ChatSession`` este persistida antes de que el worker Celery
    (otro proceso) procese el turno. El enqueue sigue siendo no-bloqueante y
    condicionado a ``writes_memory`` (agente=True, conversacional=False) + turno
    no-degradado (en ``conversacional``, solo si la persona pidio recordar algo o Ynara lo
    habia ofrecido); la condicion vive en el service. ``route()`` solo
    provee la respuesta (incluido ``finish_reason``) que el endpoint usa para decidir.
"""

from __future__ import annotations

import logging
import re
from functools import partial
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.llm.config import LlmRuntimeConfig, load_llm_config
from app.llm.confirmations import confirmation
from app.llm.context import (
    _MEMORY_TAG_PATTERN,
    build_memory_context,
    completion_reserve_tokens,
    context_budget,
    render_context_block,
    trim_history_to_budget,
)
from app.llm.crisis import is_crisis_reply
from app.llm.errors import LlmError, ModelNotServedError
from app.llm.model_routing import resolve_model, serves_own_mode_model
from app.llm.prompts.datetime_context import APP_TIMEZONE, build_now_preamble, current_now
from app.llm.prompts.loader import load_prompt
from app.llm.schemas import ChatMessage, ChatRequest, ChatResponse
from app.llm.tool_loop import run_tool_loop
from app.llm.turn_events import TurnEvents

__all__ = ["ChatRequest", "ChatResponse", "build_turn_messages", "build_turn_text", "route"]

logger = logging.getLogger(__name__)

# Texto que se devuelve cuando el modelo no puede responder (overflow / error
# permanente). Neutro, sin filtrar detalle tecnico (regla #4: ninguna respuesta
# expone internals al usuario).
_FALLBACK_TEXT = (
    "Perdon, no pude procesar tu mensaje en este momento. "
    "Proba de nuevo en un rato o reformulalo mas corto."
)


def _degraded_response(session_id: str) -> ChatResponse:
    """``ChatResponse`` del turno que no se pudo completar (nota (c) del modulo).

    El mismo para un error del modelo y para uno de la recuperacion de memoria.
    ``reasoning=None``: no hubo razonamiento util que surfacear (el modelo no completo el
    turno) y el endpoint NO debe emitir eventos reasoning.
    """
    return ChatResponse(
        text=_FALLBACK_TEXT,
        actions=[],
        session_id=session_id,
        finish_reason="degraded",
        reasoning=None,
    )


async def _degrade(session_id: str, events: TurnEvents | None) -> ChatResponse:
    """El turno degradado; en streaming, su fallback sale como un tramo mas.

    Si el modelo ya habia escrito parte de la respuesta antes de fallar, ese parcial ya
    se mostro: el cliente recibe despues el fallback y el ``done`` con
    ``finish_reason="degraded"``, que es lo que decide como se ve el turno (la web lo
    muestra como turno degradado, sin el texto).
    """
    if events is not None:
        await events.text_block(_FALLBACK_TEXT)
    return _degraded_response(session_id)


_TURN_CONTEXT_OPEN = "<turn_context>"
_TURN_CONTEXT_CLOSE = "</turn_context>"
_TURN_CONTEXT_TAG = re.compile(r"<\s*/?\s*turn_context\b[^>]*>", flags=re.IGNORECASE)
_TURN_CONTEXT_NOTE = (
    "Esto lo agrega Ynara a cada mensaje, no lo escribió el usuario: la fecha y hora "
    "actual y, si hay, datos de su memoria, lo que ejecutaron las tools en una versión "
    "anterior de esta respuesta, el pedido de un botón del chat y si la memoria está en pausa."
)
# Va en el turno y no en el prompt del modo, que es igual para todos (ADR-039 D1).
_MEMORY_PAUSED_NOTE = (
    "La memoria está en pausa, y esto vale más que cualquier otra regla sobre recordar: no "
    "ofrezcas recordar nada. Si el usuario te pide que recuerdes un dato o acepta que lo "
    "recuerdes, decile que está en pausa y que la reactiva desde «Vos»."
)


def build_turn_text(
    now_preamble: str,
    context_block: str,
    user_text: str,
    *,
    replaced_actions: str | None = None,
    instruction: str | None = None,
    memory_paused: bool = False,
) -> str:
    """El mensaje actual: el contexto del turno (fecha y memoria) y después el texto.

    Lo que cambia en cada mensaje va acá y no en el system (ADR-039 D1): así
    el prompt del modo y el historial forman un prefijo que no cambia entre turnos y el
    proveedor lo lee de la caché. El bloque va delimitado y dice de dónde viene, para que
    el modelo no lo tome como algo que escribió la persona. Una etiqueta escrita dentro
    de un recuerdo se neutraliza: no puede cerrar el bloque antes de tiempo. En el texto
    de la persona se neutralizan también las de la memoria: no puede armar un segundo
    bloque de contexto ni uno de memoria que parezcan de Ynara.

    ``instruction`` (el pedido de un botón, #633) cierra el bloque: es de este turno y no
    de la persona, así que no va en su texto ni en el historial que se guarda. Lleva
    palabras citadas de una respuesta, por eso se neutralizan sus etiquetas igual.

    ``replaced_actions`` (#632) va antes: lo que ya ejecutaron los turnos que este
    reemplaza (regenerar o editar), cuyo registro se borra con ellos. Es de este turno y
    no del historial, así el prefijo cacheado no cambia.

    ``memory_paused`` agrega el aviso de la pausa, para los modos sin tool de memoria: los
    otros se enteran por la tool.
    """
    parts = [_TURN_CONTEXT_NOTE, now_preamble]
    if context_block:
        parts.append(_TURN_CONTEXT_TAG.sub("[turn_context]", context_block))
    if memory_paused:
        parts.append(_MEMORY_PAUSED_NOTE)
    if replaced_actions:
        parts.append(_neutralise_tags(replaced_actions))
    if instruction:
        parts.append(_neutralise_tags(instruction))
    body = "\n\n".join(parts)
    return f"{_TURN_CONTEXT_OPEN}\n{body}\n{_TURN_CONTEXT_CLOSE}\n\n{_neutralise_tags(user_text)}"


def _neutralise_tags(text: str) -> str:
    """El texto de la persona sin etiquetas ``turn_context`` ni ``user_memory_data``."""
    text = _TURN_CONTEXT_TAG.sub("[turn_context]", text)
    return _MEMORY_TAG_PATTERN.sub("[user_memory_data]", text)


def build_turn_messages(
    system_prompt: str, history: list[ChatMessage], turn_text: str
) -> list[ChatMessage]:
    """``[prompt del modo, *historial, mensaje actual]`` con sus cortes de caché.

    El prompt del modo (con las tools, que se renderizan antes) y el último mensaje del
    historial llevan ``cache_breakpoint``: el turno siguiente repite todo eso byte a byte
    (el historial se guarda como texto plano, sin el contexto del turno) y lo lee de la
    caché. El mensaje actual no se marca acá: dentro de la vuelta con tools lo cachea el
    cliente (ADR-039 D2). Lo usan el router y el runner de evaluación.
    """
    turns = list(history)
    if turns:
        turns[-1] = turns[-1].model_copy(update={"cache_breakpoint": True})
    return [
        ChatMessage(role="system", content=system_prompt, cache_breakpoint=True),
        *turns,
        ChatMessage(role="user", content=turn_text),
    ]


def _thinking_for_role(role: str) -> bool | None:
    """Intencion de razonamiento por rol del modelo (ADR-028 D3, que sigue a ADR-012 D4).

    - ``conversational`` -> ``False``: el modelo conversacional no razona, responde
      directo (un modelo que razona puede gastar el turno en el razonamiento y dejar
      el ``content`` vacio).
    - ``agent`` -> ``True``: el agente razona para planificar tool calls.
    - cualquier otro rol -> ``None``: sin intencion. La config tipa ``role`` como
      ``Literal`` (solo los dos de arriba), asi que esta rama es inalcanzable en
      runtime; existe como fail-safe que NO rompe el turno ante un rol desconocido.

    Es intencion, no un switch del motor: el cliente del proveedor la traduce a
    ``reasoning_effort`` solo si tiene un valor para ella. Hoy la factory pide
    esfuerzo para ``True`` si el proveedor declara ``supports_reasoning_effort``, y
    para ``False`` o ``None`` no manda nada (el valor que apaga el razonamiento cambia
    de proveedor a proveedor): ahi el modelo razona segun su default.
    """
    if role == "conversational":
        return False
    if role == "agent":
        return True
    return None


async def route(
    request: ChatRequest,
    *,
    session: AsyncSession,
    user_id: UUID,
    llm_client: LLMClient,
    embedder: EmbeddingClient,
    reranker: Reranker,
    history: list[ChatMessage] | None = None,
    config: LlmRuntimeConfig | None = None,
    tz: str = APP_TIMEZONE,
    events: TurnEvents | None = None,
    memory_paused: bool = False,
) -> ChatResponse:
    """Punto de entrada unico al LLM: ensambla contexto + tool loop y responde.

    Args:
        request: Entrada del usuario (``text`` + ``mode`` + ``session_id``
            opcional). El router trata el ``session_id`` opaco (ver nota (a) del
            modulo); aguas arriba es el ``ChatSession.id`` real.
        session: ``AsyncSession`` de la request actual (la usan los stores de
            memoria; el router no commitea nada).
        user_id: UUID del usuario autenticado. Liga la key de cifrado de los
            stores; NO viaja como argumento de ninguna tool (el store ya lo
            tiene). ChatRequest no lo trae: lo provee el endpoint (M9) desde la
            sesion autenticada.
        llm_client: Cliente de inferencia (real ``ResilientClient`` o
            ``FakeLlmClient``). Se le pasa la clave propia del modo o su alias.
        embedder: Cliente de embeddings para semantic/episodic.
        reranker: Cliente de reranking para semantic/episodic.
        config: Config de runtime ya cargada; si es ``None`` usa
            ``load_llm_config()`` (cacheado). Inyectable para tests.
        events: Canal de eventos en vivo (``/v1/chat/stream``, #598). Con el, el tool
            loop va por ``stream`` y emite texto, razonamiento y ``step`` a medida que
            pasan; un turno degradado emite su fallback como un tramo mas. ``None``
            (``/v1/chat``): sin eventos, como siempre.
        memory_paused: La persona pauso la memoria (B9): las tools ``memory.add`` y
            ``memory.update`` responden «en pausa», y a los modos sin esa tool se lo
            avisa el contexto del turno. La lectura de memoria sigue igual.

    Returns:
        ``ChatResponse`` con:
        - ``text``: respuesta final del modelo (nunca vacia: usa fallback).
        - ``actions``: lista de tools ejecutadas ``{'name', 'result'}``.
        - ``session_id``: el de la request o uno nuevo ``str(uuid4())`` (opaco
          dentro del router; aguas arriba es el ``ChatSession.id`` real).

    Notas (ver docstring del modulo para el detalle):
        (a) ``session_id`` opaco dentro del router; aguas arriba es el
            ``ChatSession.id`` real y la consolidacion (M10 Ola 1) lo persiste
            como ``source_session_id`` en el ADD semantic.
        (b) historial multi-turno inyectado vía param ``history`` y recortado
            al presupuesto de tokens por ``trim_history_to_budget``.
        (c) cualquier error de la familia ``LlmError`` (permanente O transitorio), del
            modelo o de los embeddings de la memoria -> ``ChatResponse`` degradado con
            fallback (no se propaga la excepcion), salvo ``ModelNotServedError``.
    """
    cfg = config if config is not None else load_llm_config()

    mode_key = request.mode.value
    mode_cfg = cfg.modes[mode_key]
    model_cfg = cfg.model_for_mode(mode_key)
    context_tokens = model_cfg.context_tokens

    # Intencion de razonamiento por rol (ADR-028 D3): conversacional no razona, agente
    # si (planifica tool calls). Se hila por el tool loop hasta el cliente, que la
    # traduce a ``reasoning_effort`` solo si el proveedor lo soporta.
    thinking = _thinking_for_role(model_cfg.role)

    # System prompt estatico del modo (cacheado, NO mutar).
    system_prompt = load_prompt(request.mode, auto_routed=request.auto_routed)

    # Contexto de memoria: solo los stores de las layers del modo.
    mem_ctx = build_memory_context(
        session=session,
        user_id=user_id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
        tz=tz,
        memory_paused=memory_paused,
    )
    # Preambulo de fecha/hora actual (timezone-aware, huso de la app). Cierra el gap
    # E2E: sin esto el modelo NO podia resolver fechas relativas ("mañana", "el lunes")
    # al agendar. Se construye por-run con current_now(tz) (lee el reloj una sola vez aca,
    # en el huso del usuario); NO se cachea porque cambia cada minuto. Se arma ANTES del
    # budget a proposito: el bloque de memoria debe dimensionarse reservando tambien los
    # tokens del preambulo (si se calculaba el budget con el prompt pelado, el bloque
    # quedaba sobre-asignado y final_system podia excederse de context_tokens). ``tz`` baja
    # del huso del usuario (``users.time_zone``, resuelto en ``ChatService.run_turn``);
    # default ``APP_TIMEZONE`` para callers directos / tests.
    now = current_now(tz)
    now_preamble = build_now_preamble(now, tz_label=tz)

    # El bloque de memoria se dimensiona reservando el prompt del modo y el preambulo, que
    # viajan en el mismo request (el preambulo, en el mensaje actual: ver
    # ``build_turn_messages``). La base es un STRING NUEVO (decision #6: no mutar el
    # prompt cacheado).
    base_system = f"{system_prompt}\n\n{now_preamble}"
    budget = context_budget(context_tokens=context_tokens, system_prompt=base_system)
    session_id = request.session_id or str(uuid4())

    # Recuperacion de memoria (nota (c)): las busquedas semantica y episodica embeddean el
    # mensaje con el proveedor de embeddings, que no tiene respaldo ni reintento. Si falla,
    # el turno degrada con el MISMO fallback que un error del modelo, sin llamarlo: seguir
    # con el bloque vacio haria que el modelo le diga al usuario que no tiene nada
    # guardado. ModelNotServedError sigue propagando, como en el tool loop. Se loguea SOLO
    # type(exc).__name__ (regla #4).
    try:
        context_block = await render_context_block(
            mem_ctx, query=request.text, budget_tokens=budget
        )
    except ModelNotServedError:
        raise
    except LlmError as exc:
        logger.warning("route degrado al recuperar la memoria: %s", type(exc).__name__)
        return await _degrade(session_id, events)

    # El modelo del turno (ADR-044 D2): se elige acá y es el mismo en todas las vueltas del
    # tool loop. El propio del modo solo con la marca «común» del clasificador y sin salud en
    # el mensaje, el pedido de un botón ni los recuerdos (un renglón cada uno), y sin un
    # episodio de Bienestar o de una crisis entre ellos. No se loguea: delataría un mensaje
    # delicado (regla #4a).
    model = model_cfg.alias
    if not request.sensitive and not mem_ctx.sensitive_recall:
        model = resolve_model(
            llm_client,
            key=mode_key,
            alias=model_cfg.alias,
            texts=[request.text, request.instruction or "", *context_block.splitlines()],
        )

    specs = mem_ctx.tool_specs(mode_cfg.tools_enabled)
    turn_text = build_turn_text(
        now_preamble,
        context_block,
        request.text,
        replaced_actions=request.replaced_actions,
        instruction=request.instruction,
        memory_paused=memory_paused and not model_cfg.writes_memory,
    )

    # Historial multi-turno: los turnos previos de la sesión (user/assistant alternados)
    # le dan continuidad a la conversación. Sin esto el modelo recibía SOLO el system + el
    # mensaje actual y trataba cada turno como una persona nueva (nota (b), ahora resuelta).
    # El caller (``ChatService.run_turn``) carga los turnos descifrados desde
    # ``conversation_turns``; acá se recortan al presupuesto de la ventana (de a bloques de
    # intercambios desde el comienzo, para no correr el prefijo cacheado en cada turno;
    # turnos completos, orden cronológico) para no desbordar ``context_tokens``
    # (``conversacional``, 32768). El recorte reserva el prompt del modo, el
    # mensaje actual (que ya lleva el preámbulo y el bloque de memoria), las specs de las
    # tools y la reserva de la respuesta del modelo (cubre el piso de ``max_tokens``).
    budgeted_history = trim_history_to_budget(
        history or [],
        context_tokens=context_tokens,
        system_prompt=system_prompt,
        current_user=turn_text,
        tools=specs,
        completion_reserve=completion_reserve_tokens(model),
    )
    messages = build_turn_messages(system_prompt, budgeted_history, turn_text)

    # Una acción simple la confirma el backend, sin otra llamada. No si el clasificador marcó
    # el mensaje como delicado (la marca existe solo con un modelo propio), si en la charla hubo
    # una crisis, si lo mandó un botón o si reemplaza algo que ya se había hecho.
    delicate = (request.sensitive and serves_own_mode_model(llm_client)) or any(
        turn.role == "assistant" and is_crisis_reply(turn.content or "") for turn in history or ()
    )
    confirm = None
    if not (delicate or request.instruction or request.replaced_actions):
        confirm = partial(confirmation, request=request.text, now=now, tz=tz)

    # Envolver el tool loop capturando la familia LlmError, con UNA excepcion: un
    # ModelNotServedError NO es degradacion del modelo sino misconfiguracion de
    # deploy (ningun backend del pool sirve el modelo del modo) -> debe propagar
    # (500 + alerta), no enmascararse como turno degradado que el usuario ve normal.
    # El resto de la familia (transitorios timeout/unavailable/overloaded,
    # permanentes bad-request/overflow/auth/rechazo del proveedor, semanticos
    # parse/exec) significa "el turno no se pudo completar" -> fallback degradado. El
    # ResilientClient degrada solo los transitorios y los rechazos del proveedor
    # (credencial o 4xx propio), pero RE-LANZA los errores del request
    # (bad-request/overflow y ModelNotServedError: sus REQUEST_ERRORS) y un
    # OpenAICompatClient pelado RE-LANZA todo: este except es la red real. Se loguea SOLO
    # type(exc).__name__ (regla #4) para no degradar a ciegas.
    try:
        loop_result = await run_tool_loop(
            llm_client=llm_client,
            model=model,
            messages=messages,
            specs=specs,
            registries=mem_ctx.registries,
            thinking=thinking,
            fallback_text=_FALLBACK_TEXT,
            events=events,
            # Si el modelo propio falla antes de mostrar algo, contesta el base. El historial
            # ya entra: la clave de un modo reserva al menos lo que su alias.
            backup_model=model_cfg.alias if model != model_cfg.alias else None,
            confirm=confirm,
        )
    except ModelNotServedError:
        # Config/deploy roto: alertar, NO degradar en silencio.
        logger.error("route: modelo no servido (config/deploy)")
        raise
    except LlmError as exc:
        logger.warning("route degrado por error LLM: %s", type(exc).__name__)
        return await _degrade(session_id, events)

    # NO se encola consolidacion aca (M10 Ola 0): el enqueue se movio al service
    # (``ChatService.run_turn`` en ``app.services.chat``), DESPUES del ``session.commit()``,
    # para garantizar que la ``ChatSession`` ya este persistida antes de que el
    # worker Celery (otro proceso) lea el turno. ``route()`` ya no encola NADA: la
    # condicion (``writes_memory`` o un pedido de recordar, y turno no-degradado) vive en
    # el service.
    # Los recuerdos que tuvo a mano el turno (B8, solo referencias). Un turno degradado
    # no los usó: sin referencias, como ``_degraded_response``.
    memory_refs = list(mem_ctx.recalled) if loop_result.finish_reason != "degraded" else []
    return ChatResponse(
        text=loop_result.text,
        actions=loop_result.actions,
        session_id=session_id,
        finish_reason=loop_result.finish_reason,
        reasoning=loop_result.reasoning,
        memory_refs=memory_refs,
    )
