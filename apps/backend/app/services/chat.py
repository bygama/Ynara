"""Service del turno de chat: orquestación transaccional de ``POST /v1/chat[/stream]``.

Capa de dominio entre los endpoints (``app/api/v1/chat.py``) y el router LLM +
los stores. Ejecuta el trabajo transaccional de UN turno sobre una ``ChatSession``
**ya resuelta**: invoca el router LLM, persiste los 2 turnos (user + modelo),
commitea y encola la consolidación DESPUÉS del commit. NO importa FastAPI (como
``services/auth.py``).

Reparto router ↔ service:

- **Router (HTTP):** inyección de deps, rate-limit (Redis), resolución del ciclo de
  vida de la ``ChatSession`` (``resolve_chat_session``: crea/valida + 404/409 — vive
  en el borde HTTP porque levanta ``HTTPException``), y el wire (``ChatHttpResponse``
  o el stream SSE). El ``commit`` ocurre dentro de ``run_turn`` (ver más abajo).
- **Service (dominio):** ``run_turn`` = router LLM → persistir turnos → commit →
  enqueue post-commit.

Protocolo de crisis (compuerta 2 de ADR-028, ADR-030 D7): lo primero que hace
``run_turn`` es ``detect_crisis`` sobre el mensaje. Con señal, en cualquier modo, el
turno es solo ``CRISIS_RESPONSE``: sin modelo, sin memoria, sin tools y sin
``consolidate_turn`` (``crisis_turn``). Vale igual para ``/chat`` y ``/chat/stream``.

Orden transaccional (decisión #2 M9 + M10 Ola 0):
``resolve_chat_session`` (flush en el router, asigna el id sin commit) → ``route()``
→ ``session.commit()`` DESPUÉS de ``route()`` → ``consolidate_turn.delay()`` DESPUÉS
del commit. Es seguro commitear al final porque ``route()`` no propaga los errores del
modelo ni los de los embeddings con que busca en la memoria: devuelve el turno degradado
(``finish_reason='degraded'``). Así se evita persistir una ``ChatSession`` huérfana y se
mantiene el commit único por request. La excepción es ``ModelNotServedError`` (deploy
roto): propaga como 500 y, igual que un bug inesperado antes del commit, ``get_db()``
hace rollback y nada se persiste (ni se encola: el enqueue es lo último). El ``commit``
queda JUNTO al enqueue (no en el endpoint) porque el enqueue-post-commit es un
invariante de dominio: separarlos rompería la garantía de "encolar solo después de
persistir".

Tools SÍNCRONAS en el turno (ADR-022): las tools de agente (``calendar``/``task``) ya
NO se accionan async por detrás. ``route()`` corre el tool-loop de producción con el
registry REAL (``build_chat_tool_registry`` vía ``build_memory_context``): las tool
calls que el modelo emita ESCRIBEN dentro de ``route()`` sobre ESTA misma sesión, y el
``session.commit()`` de abajo las persiste atómicas con el turno (un solo commit). Por
eso ``run_turn`` ya NO encola ``agent_turn_pass`` (seguir haciéndolo dispararía al
agente DOS veces por turno; ver ADR-022). La consolidación de MEMORIA sí sigue async
(``_enqueue_consolidation``, gateada por ``writes_memory`` o por un pedido de recordar).

SAVEPOINT en turnos degradados (fix de la consecuencia negativa de ADR-022): ``route()``
degrada el turno ante un ``LlmError`` (``finish_reason='degraded'``), pero una tool pudo
haber flusheado un ``calendar_event`` / ``task`` ANTES de que el LLM degradara (en esa o
en una iteración posterior del tool-loop). Para no commitear un evento/tarea fantasma sin
un turno de conversación que lo confirme, ``run_turn`` envuelve ``route()`` en un
``begin_nested()`` (SAVEPOINT): en un turno degradado se hace ``rollback()`` del nested
(descarta SOLO las escrituras de tools; la ``ChatSession`` queda afuera y sobrevive como
ancla), y en el camino feliz se libera el SAVEPOINT y el commit único persiste todo
atómico. Cubre TODOS los puntos donde ``route()`` captura un ``LlmError`` (no solo "una
iteración posterior"), eliminando el desajuste DB-tiene-evento / turnos-vacíos.
"""

from __future__ import annotations

import logging
import re
import time
import unicodedata
from contextlib import suppress
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import decrypt_for_user
from app.core.timezones import tz_or_app
from app.enums import Mode, TurnRole
from app.llm.actions_line import strip_actions_lines
from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.llm.config import load_llm_config
from app.llm.context import history_window_start
from app.llm.crisis import CRISIS_RESPONSE, detect_crisis, is_crisis_reply
from app.llm.memory_engine import memory_offer
from app.llm.mode_classifier import (
    HISTORY_MESSAGES,
    SENSITIVITY_MAX_TOKENS,
    ModeChoice,
    classify_mode,
)
from app.llm.model_routing import has_own_model, serves_own_mode_model
from app.llm.prompts.instructions import instruction_text
from app.llm.router import route
from app.llm.schemas import ChatMessage, ChatRequest, ChatResponse
from app.llm.tool_loop import effects_ack_text
from app.llm.turn_events import TurnEvents
from app.llm.turn_phases import current_turn_phases, elapsed_ms, paused_turn_phases
from app.llm.usage import MeteredClient, UsageTally
from app.memory.conversation_turns import ConversationTurnStore
from app.models.conversation_turn import ConversationTurn
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.chat import ChatHttpRequest
from app.schemas.conversation_turn import ConversationTurnCreate, ConversationTurnOut, TurnAction
from app.services.turn_actions import (
    compact_actions,
    keeps_turn,
    lasting_actions,
    render_replaced_actions_line,
    with_actions_line,
)
from app.services.turn_trace import TurnTiming, log_turn_trace
from app.services.usage import LlmUsageStore, usage_day
from app.workflows.consolidation import consolidate_turn


@dataclass(frozen=True)
class ReplacedTurns:
    """Los turnos que reemplaza un pedido con ``drop_last_turns``: ``start <= seq < stop``.

    Se calcula una sola vez, con los turnos que se leyeron para el historial, y se borra
    exactamente eso al guardar el turno nuevo: un turno concurrente que entre en el medio
    queda en ``seq >= stop`` y no se borra. ``start=None`` es «desde el principio» (había
    menos intercambios que los pedidos). ``stop`` es además el piso del ``seq`` del turno
    nuevo: los ``seq`` de una sesión nunca se reusan, así un ``consolidate_turn`` en cola
    de un turno borrado no puede tomar la fila del que lo reemplaza.

    ``actions`` es lo que ejecutaron las tools de los turnos reemplazados y sigue en pie
    (``lasting_actions``, #632): el registro se borra con los turnos, los efectos no. El
    turno nuevo se lo dice al modelo y lo guarda junto con lo suyo.
    """

    start: int | None
    stop: int
    actions: tuple[TurnAction, ...] = ()


def _replaced(replaced_turns: list[ConversationTurnOut], start: int | None) -> ReplacedTurns:
    """El rango de ``replaced_turns`` (no vacío) con lo que dejaron hecho sus tools."""
    return ReplacedTurns(
        start=start,
        stop=replaced_turns[-1].seq + 1,
        actions=tuple(
            lasting_actions(action for turn in replaced_turns for action in turn.actions or ())
        ),
    )


def split_last_exchanges(
    turns: list[ConversationTurnOut], count: int
) -> tuple[list[ConversationTurnOut], ReplacedTurns | None]:
    """Separa los últimos ``count`` intercambios de ``turns`` (en orden cronológico).

    Un intercambio es un turno del usuario y lo que vino después: el corte va en el
    ``count``-ésimo turno del usuario contando desde el final. Devuelve los turnos que
    quedan y el rango de ``seq`` reemplazado; con menos intercambios, no queda ninguno y
    el rango arranca desde el principio. Con ``count <= 0`` o sin turnos, no hay rango.
    """
    if count <= 0 or not turns:
        return turns, None
    seen = 0
    for index in range(len(turns) - 1, -1, -1):
        if turns[index].role == TurnRole.USER:
            seen += 1
            if seen == count:
                return turns[:index], _replaced(turns[index:], turns[index].seq)
    return [], _replaced(turns, None)


def split_stopped_exchange(
    turns: list[ConversationTurnOut], text: str
) -> tuple[list[ConversationTurnOut], ReplacedTurns | None]:
    """El último intercambio de ``turns``, si es el de una pregunta detenida (``replace_stopped``).

    Una pregunta detenida antes de su respuesta pudo quedar guardada o no (el turno
    degradó, quedó vacío o se revirtió). Mandarla de nuevo reemplaza el último
    intercambio solo si su pregunta es exactamente ``text``, la que se manda de nuevo;
    si no, no reemplaza nada: borrar a ciegas se comería el intercambio anterior, que la
    persona sigue viendo. Mismo resultado que ``split_last_exchanges``.
    """
    # Límite aceptado: si la persona mandó la misma pregunta dos veces seguidas y la
    # segunda (detenida) no se guardó, se reemplaza la primera, idéntica.
    kept, replaced = split_last_exchanges(turns, 1)
    if replaced is None or len(kept) == len(turns):
        return turns, None
    question = turns[len(kept)]
    if question.role != TurnRole.USER or question.content != text:
        return turns, None
    return kept, replaced


# Lo que pasa de una sesión a la siguiente cuando ``auto`` cambia de modo (ADR-038 D2):
# los últimos intercambios, con cada mensaje recortado. Con el tope, lo traído son a lo
# sumo ~6 * 600 caracteres (unos 1000 tokens), y ``route()`` lo recorta además al
# presupuesto de la ventana como cualquier historial.
CARRY_OVER_EXCHANGES = 3
CARRY_OVER_MAX_CHARS = 600


def _clip(text: str, limit: int) -> str:
    """``text`` con a lo sumo ``limit`` caracteres; si se corta, termina en «…»."""
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def carry_over_messages(turns: list[ConversationTurnOut]) -> list[ChatMessage]:
    """El historial que lleva un cambio de modo: los últimos intercambios de ``turns``.

    ``turns`` son los turnos recientes de la sesión de la que se viene, en orden
    cronológico. Se quedan los últimos ``CARRY_OVER_EXCHANGES`` intercambios (el corte
    va en un turno del usuario, así no arranca con una respuesta suelta) y cada mensaje
    se recorta a ``CARRY_OVER_MAX_CHARS``; el turno del modelo lleva, después del recorte,
    su registro de acciones (``with_actions_line``). Si alguno es una respuesta a una crisis
    (``is_crisis_reply``), no se lleva nada: la crisis no sale de su conversación.
    """
    kept, _ = split_last_exchanges(turns, CARRY_OVER_EXCHANGES)
    window = turns[len(kept) :]
    # Con menos intercambios que el tope, la ventana puede arrancar en una respuesta suelta.
    while window and window[0].role != TurnRole.USER:
        window = window[1:]
    if any(turn.role == TurnRole.MODEL and is_crisis_reply(turn.content) for turn in window):
        return []
    return [
        ChatMessage(
            role=_TURN_ROLE_TO_CHAT.get(turn.role, "assistant"),
            # El registro de acciones va después del recorte: si no, se lo comería.
            content=with_actions_line(_clip(turn.content, CARRY_OVER_MAX_CHARS), turn.actions),
        )
        for turn in window
    ]


class TurnNotReplaceableError(Exception):
    """``drop_last_turns`` alcanza un intercambio cuya respuesta es de una crisis.

    Esa respuesta es la marca que retiene el modo de la conversación (ADR-038 D1) y hace
    sensible su resumen (ADR-030 D6): borrarla las perdería. El endpoint la traduce a un
    409 con un código neutro. Sin mensaje propio: no delata la crisis.
    """


class _TurnNotPersistedError(Exception):
    """Los turnos de crisis no se guardaron (colisión de ``seq``): se revierte todo."""


def crisis_fallback(session_id: UUID | None) -> ChatResponse:
    """La respuesta del protocolo cuando ni siquiera se pudo resolver la sesión.

    Para el endpoint: con señal de crisis, si ``resolve_chat_session`` falla (base caída,
    404, 409), las líneas salen igual. Devuelve el id que mandó el cliente o uno nuevo
    que no queda guardado (el turno siguiente da 404, como una sesión borrada).
    """
    return ChatResponse(
        text=CRISIS_RESPONSE,
        actions=[],
        session_id=str(session_id or uuid4()),
        finish_reason="stop",
    )


logger = logging.getLogger(__name__)

# Tope defensivo de cuántos turnos previos se cargan como historial. ``route()`` además
# recorta por presupuesto de tokens (``trim_history_to_budget``): este cap solo acota
# cuánto se trae de la DB y se descifra por turno (una sesión muy larga no descifra cientos
# de filas para que el router descarte casi todas). 100 mensajes = 50 intercambios, unos
# 15.000 tokens con respuestas típicas: entra en la ventana de ``conversacional`` (32768).
# La ventana empieza en un múltiplo del bloque (``history_window_start``), no en los últimos
# 100: así su comienzo no se corre en cada turno y el historial sigue en la caché (ADR-039).
_HISTORY_MAX_MESSAGES = 100

# Mapeo de rol de turno persistido -> rol del ``ChatMessage`` que espera el modelo.
_TURN_ROLE_TO_CHAT = {TurnRole.USER: "user", TurnRole.MODEL: "assistant"}

# Reintentos de persistencia de turnos ante una colisión de ``seq`` (MEM-SACRED-01).
# Dos turnos concurrentes sobre la MISMA sesión pueden leer el mismo ``next_seq`` (TOCTOU)
# y colisionar en ``UniqueConstraint(session_id, seq)`` al flushear. El UNIQUE es el
# guardián de última instancia: ante el ``IntegrityError`` se reintenta con un ``seq``
# fresco en un savepoint (bajo READ COMMITTED el retry ve el turno concurrente ya
# commiteado y obtiene el próximo libre). 3 intentos cubren varios writers concurrentes.
_PERSIST_MAX_ATTEMPTS = 3

# Turnos que no se consolidan: el degradado (falló el modelo) y el que el proveedor
# rechazó (ADR-031 D7). En los dos, lo que ve el usuario no es una respuesta del modelo.
_NO_CONSOLIDATION_REASONS = frozenset({"degraded", "content_filter"})

# La persona pide recordar algo («acordate», «guardalo», «anotá que soy…»). Es solo un filtro
# para no pagar una extracción por turno: si hay permiso para guardar lo decide el control
# (``memory_engine``). Por eso es amplio: si sobra, cuesta una llamada; si falta, se pierde.
# No entran «¿te acordás?» (pregunta) ni «recordame» (un aviso, que es agenda).
_MEMORY_REQUEST_RE = re.compile(
    r"""
    \b(?:
        acord(?:ate|arte)|acu[eé]rdate|acuerdes|recuerdes|sepas
        |(?:guard|anot|memoriz)(?:[aá](?:me|te)?(?:l[oa]s?)?|es|ar(?:me|te)?l[oa]s?|ar\ que)
        |record(?:[aá]|al[oa]s?|arl[oa]s?|ar\ que)
        |(?<!me\ )(?<!te\ )recuerda(?:l[oa]s?|\ que)|gu[aá]rda(?:l[oa]s?|tel[oa]s?)
        |registr[aá](?:l[oa]s?|\ que)
        |(?:no|nunca|ni)\ (?:te\ )?(?:l[oa]s?\ )?(?:vayas\ a\ )?olvid(?:[eé]s|ar(?:te)?(?:l[oa]s?)?)
        |(?:no|nunca)\ se\ te\ (?:vaya\ a\ )?olvid(?:e|ar)
        |t[eé]n(?:[eé]|[eé]?l[oa]s?|erl[oa]s?|gas)?\ (?:\w+\ )?(?:en\ cuenta|presente)
        |tom[aá]\ nota|tu\ memoria
    )\b
    """,
    re.IGNORECASE | re.VERBOSE,
)


def _asks_to_remember(text: str, previous_reply: str | None) -> bool:
    """``True`` si ``text`` pide recordar algo o contesta una oferta de Ynara de recordarlo."""
    text = unicodedata.normalize("NFC", text)
    return bool(_MEMORY_REQUEST_RE.search(text)) or memory_offer(previous_reply) is not None


class ChatService:
    """Ejecuta el turno de chat de UN usuario sobre una ``ChatSession`` resuelta.

    Recibe las deps por argumento (sesión async + ``user_id`` del JWT + los clientes
    LLM/embedder/reranker), igual que el router pasaba a ``route()``. Sin estado entre
    turnos: una instancia por request.
    """

    def __init__(
        self,
        session: AsyncSession,
        user_id: UUID,
        *,
        llm_client: LLMClient,
        embedder: EmbeddingClient,
        reranker: Reranker,
    ) -> None:
        self._session = session
        self._user_id = user_id
        self._llm_client = llm_client
        self._embedder = embedder
        self._reranker = reranker
        # El uso del clasificador de este pedido, para la traza del turno.
        self._classifier_usage: UsageTally | None = None

    async def choose_mode(
        self,
        text: str,
        *,
        previous: ChatSession | None,
        previous_open: bool = False,
        now: datetime | None = None,
    ) -> ModeChoice:
        """Elige el modo de un pedido ``mode: "auto"`` con el clasificador (ADR-035).

        ``previous`` es la sesión que sigue el pedido y ``previous_open``, si sigue
        abierta; el endpoint ya descartó una abierta con una crisis (``crisis_holds``). Si
        algún modo tiene un modelo propio, el clasificador dice además si el mensaje es
        delicado (``ModeChoice.sensitive``, ADR-044 D2), con los últimos mensajes de esa
        sesión a la vista (``_classifier_history``).

        Nunca falla el turno: ``classify_mode`` cae al modo previo o al default si el
        modelo falla. Sus tokens se suman al uso del día del ``now`` (el del chequeo del
        tope diario), en un savepoint propio; el commit único de ``run_turn`` los persiste.
        """
        own_models = serves_own_mode_model(self._llm_client)
        # Los tokens de «delicado» y de «comun» no son los mismos: se anota al menos el tope.
        usage = UsageTally(min_completion_tokens=SENSITIVITY_MAX_TOKENS if own_models else 0)
        phases = current_turn_phases()
        history: list[ChatMessage] | None = []
        if own_models and previous is not None:
            # En un savepoint: si la lectura falla, el turno sigue, como delicado.
            try:
                async with self._session.begin_nested():
                    history = await self._classifier_history(previous, is_open=previous_open)
            except Exception as exc:
                logger.warning("classifier history unavailable: %s", type(exc).__name__)
                history = None
        started = time.monotonic()
        # Sus llamadas no son del turno: en la traza va solo su duración (``classifier_ms``).
        with paused_turn_phases():
            choice = await classify_mode(
                text,
                llm_client=MeteredClient(self._llm_client, usage),
                previous_mode=previous.mode if previous is not None else None,
                history=history or (),
            )
        if history is None:
            choice = replace(choice, sensitive=True)
        if phases is not None:
            phases.classifier_ms = elapsed_ms(started)
        if usage.by_model():
            await self._record_usage(usage, day=usage_day(now or datetime.now(UTC)))
        self._classifier_usage = usage
        return choice

    async def _classifier_history(
        self, previous: ChatSession, *, is_open: bool
    ) -> list[ChatMessage] | None:
        """Los últimos mensajes de ``previous`` para el clasificador (ADR-044 D2).

        Una sesión terminada no lleva historial: el mensaje abre otra conversación.
        ``None`` si ``previous`` es de Bienestar o tuvo una respuesta a una crisis: su
        historial no sale de ahí y el turno es delicado diga lo que diga el clasificador.
        Una sesión abierta con una crisis no llega hasta acá (``crisis_holds``); si igual
        aparece una respuesta así entre lo leído, tampoco sale.
        """
        if previous.mode == Mode.BIENESTAR:
            return None
        if not is_open:
            return None if await self._session_had_crisis(previous) else []
        turns = await ConversationTurnStore(self._session, self._user_id).list_recent_for_session(
            previous.id, HISTORY_MESSAGES
        )
        if any(is_crisis_reply(turn.content) for turn in turns):
            return None
        return [
            ChatMessage(
                role=_TURN_ROLE_TO_CHAT.get(turn.role, "assistant"),
                content=turn.content,
            )
            for turn in turns
        ]

    async def crisis_holds(self, chat_session: ChatSession, *, is_open: bool) -> bool:
        """``True`` si un pedido ``auto`` sobre ``chat_session`` sigue en su modo (ADR-038 D1).

        Vale para una sesión abierta (``is_open``: sin ``ended_at`` ni inactiva, lo
        calcula el endpoint una vez por turno) de cualquier modo que tuvo una respuesta a
        una crisis (``_session_had_crisis``). La marca dura hasta que la conversación
        termina. Una sesión sin crisis da ``False`` y el clasificador elige como siempre.

        Sin log a propósito (ADR-030 D7): cualquier rastro desde acá delata la crisis.
        """
        return is_open and await self._session_had_crisis(chat_session)

    async def _session_had_crisis(self, chat_session: ChatSession) -> bool:
        """``True`` si algún turno del modelo de la sesión es una respuesta a una crisis.

        La marca es la respuesta guardada (``is_crisis_reply``: la del protocolo o la del
        modelo que siguió su regla), sin columna aparte: la misma que usa la marca de
        sensible del resumen (ADR-030 D6). Trae solo los turnos del modelo, del más viejo
        al más nuevo, y descifra de a uno hasta la primera que da: la crisis suele estar
        al principio de la conversación que retiene. La consulta vive acá y no en
        ``ConversationTurnStore`` porque ``app/memory/`` es ruta de la compuerta de
        tablas sagradas (mismo criterio que ``_delete_replaced``).
        """
        stmt = (
            select(ConversationTurn.content)
            .where(
                ConversationTurn.user_id == self._user_id,
                ConversationTurn.session_id == chat_session.id,
                ConversationTurn.role == TurnRole.MODEL,
            )
            .order_by(ConversationTurn.seq.asc())
        )
        for blob in await self._session.scalars(stmt):
            if is_crisis_reply(decrypt_for_user(self._user_id, blob)):
                return True
        return False

    async def _carried_history(self, carry_from: ChatSession, *, mode: Mode) -> list[ChatMessage]:
        """Los últimos intercambios de la sesión de la que viene un cambio de modo (ADR-038 D2).

        ``carry_from`` llega solo si estaba abierta (lo mira el endpoint): una terminada
        empieza una conversación nueva. Nada si es del mismo modo, si alguno de los dos
        modos es Bienestar (lo de Bienestar no sale ni entra a otra conversación) o si la
        sesión previa tuvo alguna vez una respuesta a una crisis.
        """
        if carry_from.mode == mode or Mode.BIENESTAR in (carry_from.mode, mode):
            return []
        if await self._session_had_crisis(carry_from):
            return []
        turns = await ConversationTurnStore(self._session, self._user_id).list_recent_for_session(
            carry_from.id, 2 * CARRY_OVER_EXCHANGES
        )
        return carry_over_messages(turns)

    async def run_turn(
        self,
        chat_session: ChatSession,
        body: ChatHttpRequest,
        *,
        now: datetime | None = None,
        events: TurnEvents | None = None,
        carry_from: ChatSession | None = None,
        auto_routed: bool = False,
        sensitive: bool = True,
        memory_paused: bool = False,
    ) -> ChatResponse:
        """Ejecuta el trabajo transaccional de un turno y devuelve el ``ChatResponse`` crudo.

        Helper compartido por ``/chat`` y ``/chat/stream``: ambos hacen EXACTAMENTE el
        mismo trabajo de router + commit; la única diferencia es cómo serializan el
        resultado (``ChatHttpResponse`` vs eventos SSE). Devolver el ``ChatResponse``
        crudo (sin armar el wire) mantiene ese ensamblado en los endpoints; el
        ``chat_session`` ya lo tiene el endpoint (lo resolvió antes de llamar acá).

        Orden: ``route()`` → persistir turnos → ``commit`` → enqueue de consolidación
        post-commit (ver el docstring del módulo). El ``chat_session`` llega YA resuelto
        y flusheado por el router (su ``id`` está asignado).

        Tools SÍNCRONAS (ADR-022): las tool calls de agente (``calendar``/``task``) que
        el modelo emita se EJECUTAN dentro de ``route()`` (tool-loop de producción con el
        registry real) sobre esta misma sesión, y el ``commit`` de abajo las persiste
        atómicas con el turno. Por eso NO se encola ``agent_turn_pass``: el efecto ya
        ocurrió y el modelo pudo confirmarlo en su respuesta ("listo, te agendé...").

        ``now`` es el instante con el que el endpoint chequeó el tope diario: el uso del
        turno se suma a ese mismo día aunque el turno termine pasada la medianoche. Sin
        ``now``, se toma el instante actual.

        ``events`` (solo ``/chat/stream``, #598) pasa a ``route()``: el texto, el
        razonamiento y los ``step`` de las tools salen mientras el turno corre. El orden
        transaccional no cambia: el commit sigue al final y el endpoint manda el
        ``done`` recién cuando esto vuelve.

        ``carry_from`` es la sesión abierta de la que viene un cambio de modo de ``auto``:
        si la sesión del turno todavía no tiene historial, el modelo ve como historial los
        últimos intercambios de aquella (``_carried_history``, ADR-038 D2). Es solo
        contexto: no se copia a la sesión nueva.

        ``auto_routed`` llega al router (``ChatRequest.auto_routed``): el turno vino de
        «Automático» con el clasificador y sin retención por crisis, y elige qué dicen los
        modos sin agenda ante un pedido de agendar (ADR-038 D3).

        ``sensitive`` también llega al router: ``False`` solo si el clasificador marcó el
        mensaje como común (ADR-044 D2). No se loguea, no se guarda y no sale en la
        respuesta.

        ``memory_paused`` (B9) lo resuelve el endpoint desde ``preferences.memory_paused``:
        con la memoria en pausa el turno se responde y se guarda igual, pero no se encola
        su consolidación y ``memory.add`` / ``memory.update`` responden «en pausa».

        Returns:
            El ``ChatResponse`` crudo del router. NO arma ``ChatHttpResponse`` ni SSE.
        """
        # Protocolo de crisis (compuerta 2 de ADR-028, ADR-030 D7): antes de cargar
        # historial o memoria y antes del modelo, en cualquier modo. Si hay señal, el turno
        # es solo la respuesta fija del protocolo. Ver ``crisis_turn``.
        if detect_crisis(body.text) is not None:
            return await self.crisis_turn(chat_session, body)
        started = time.monotonic()

        # Router LLM. No propaga los errores del modelo ni los de los embeddings de la
        # búsqueda de memoria (devuelve el turno degradado), por eso es seguro commitear
        # después. La excepción es ModelNotServedError (deploy roto): propaga como 500 y
        # get_db() hace rollback.
        #
        # SAVEPOINT alrededor de route() (ADR-022, fix del commit de tool degradado): las
        # tools de agente (``calendar``/``task``) hacen ``flush`` dentro de ``route()`` sobre
        # ESTA sesión. Si el turno DEGRADA (``route()`` capturó un ``LlmError`` en CUALQUIER
        # punto, incluida una iteración posterior del tool-loop después de que una tool ya
        # flusheó), no queremos commitear un evento/tarea fantasma sin un turno de
        # conversación que lo confirme. El savepoint acota las escrituras de las tools: en un
        # turno degradado se hace ``rollback()`` del nested para descartar SOLO esas
        # escrituras (la ``ChatSession`` flusheada por el router queda fuera del savepoint y
        # sobrevive como ancla de la sesión). En el camino feliz el savepoint se libera con
        # ``commit()`` del nested (no commitea a disco; solo libera el SAVEPOINT) y el commit
        # único de abajo persiste todo atómico.
        # Historial multi-turno: turnos previos de ESTA sesión (descifrados) para darle
        # continuidad conversacional al modelo. Sin esto el router armaba [system, user]
        # desde cero y el modelo trataba cada turno como una persona nueva. Se carga ANTES
        # del savepoint (es solo lectura) y route() lo recorta al presupuesto de la ventana.
        # En el primer turno de la sesión la lista viene vacía.
        history, replaced = await self._load_history(
            chat_session,
            drop=body.drop_last_turns,
            stopped=body.text if body.replace_stopped else None,
        )
        # Antes de traer el de otra sesión: el worker busca la oferta solo en esta.
        previous_reply = (
            history[-1].content if history and history[-1].role == "assistant" else None
        )
        if not history and carry_from is not None:
            history = await self._carried_history(carry_from, mode=body.mode)

        # Traducir al contrato de dominio del router. session_id va como str del UUID
        # real de la ChatSession (el router lo trata opaco). ``replaced_actions`` (#632):
        # lo que ya ejecutaron los intercambios que este turno reemplaza, que el modelo ya
        # no ve en el historial pero cuyos efectos siguen (un evento creado sigue creado).
        domain_req = ChatRequest(
            text=body.text,
            mode=body.mode,
            session_id=str(chat_session.id),
            auto_routed=auto_routed,
            # «Seguir» no cambia de modelo a mitad de una respuesta (ADR-044 D2).
            sensitive=sensitive or body.instruction == "continue",
            replaced_actions=render_replaced_actions_line(replaced.actions if replaced else ()),
            instruction=instruction_text(body.instruction, body.continue_after),
        )

        # Huso del usuario para el preámbulo de fecha/hora (resuelve "mañana"/"el lunes"
        # contra SU huso, no el de la app). Se lee de ``users.time_zone``; si la fila no
        # se resuelve o el huso no se reconoce, cae a ``APP_TIMEZONE``.
        tz = await self._resolve_user_tz()

        # Uso de tokens del turno (tope diario): cada llamada al modelo dentro de route()
        # se anota en el tally, también las de un turno que termina degradado.
        usage = UsageTally()
        savepoint = await self._session.begin_nested()
        resp = await route(
            domain_req,
            session=self._session,
            user_id=self._user_id,
            llm_client=MeteredClient(
                self._llm_client,
                usage,
                base_alias=load_llm_config().model_for_mode(body.mode.value).alias,
            ),
            embedder=self._embedder,
            reranker=self._reranker,
            history=history,
            tz=tz,
            events=events,
            memory_paused=memory_paused,
        )
        # Si el modelo imitó la línea del registro de su historial, no se muestra ni se guarda.
        # El tool loop ya la saca de cada llamada; esto es el respaldo.
        resp = resp.model_copy(update={"text": strip_actions_lines(resp.text)})
        if (
            resp.finish_reason != "degraded"
            and not resp.text
            and keeps_turn(compact_actions(resp.actions) or ())
        ):
            # Sin texto pero con un efecto que queda (#650) o un ``memory.add`` por
            # consolidar (#655): el efecto se commitea igual y la consolidación necesita el
            # turno, así que se guarda con su registro y el acuse del tool loop (el neutro
            # si lo cortó un tope), que la persona también ve (en el stream sale como un
            # tramo más).
            ack = effects_ack_text(resp.finish_reason, resp.actions)
            resp = resp.model_copy(update={"text": ack})
            if events is not None:
                await events.text_block(ack)
        if resp.finish_reason == "degraded":
            # Turno degradado: descartar las escrituras de tools flusheadas dentro del
            # savepoint (evita el evento/tarea fantasma sin turno que lo confirme).
            await savepoint.rollback()
        else:
            # Camino feliz: liberar el SAVEPOINT (no es un commit a disco). El commit único
            # de abajo persiste las escrituras de tools + el turno atómicos.
            await savepoint.commit()

        # El uso va FUERA del savepoint de las tools (un turno degradado también gastó) y
        # antes del commit único, aunque no se persistan turnos.
        await self._record_usage(usage, day=usage_day(now or datetime.now(UTC)))

        # Persistir los 2 turnos (user + modelo) ANTES del commit, en la MISMA
        # transacción que la ChatSession: turnos + sesión son atómicos por el commit único.
        # El ``seq`` del turno del usuario viaja a la consolidación para marcarlo como
        # consolidado (idempotencia del worker); ``None`` si no se persistió.
        turn_seq: int | None = None
        if resp.finish_reason != "degraded" and resp.text:
            # Regenerar / editar (``drop_last_turns``): los intercambios reemplazados se
            # borran recién acá, junto con el turno nuevo. Un turno degradado no los
            # borra, así reintentar el mismo pedido no se come uno más.
            turn_seq = await self._persist_turns(
                chat_session, body=body, resp=resp, replaced=replaced
            )

        # Commit AL FINAL, después de route(): persiste la ChatSession + los turnos (y lo
        # que hayan escrito los stores en esta sesión). Si saltara un bug inesperado antes
        # de acá, get_db() hace rollback y nada se persiste.
        await self._session.commit()

        # Enqueue de consolidación DESPUÉS del commit (M10 Ola 0): garantiza que la
        # ChatSession ya esté persistida antes de que el worker Celery (otro proceso) lea
        # el turno. .delay() es no-bloqueante y fail-open (ver _enqueue_consolidation).
        #
        # NO se encola ``agent_turn_pass`` (ADR-022): las tools de agente
        # (``calendar``/``task``) ya se ejecutaron SÍNCRONAS dentro de ``route()`` (el
        # tool-loop de producción usa el registry real vía ``build_chat_tool_registry``)
        # y se commitearon atómicas con el turno arriba. Seguir encolando la pasada async
        # dispararía al agente DOS veces por turno. La consolidación de memoria SÍ sigue async.
        if not memory_paused:
            await self._enqueue_consolidation(
                chat_session,
                body=body,
                resp=resp,
                turn_seq=turn_seq,
                previous_reply=previous_reply,
            )

        # Traza del turno (ids y números, regla #4a): una línea de log, ya commiteado.
        log_turn_trace(
            user_id=self._user_id,
            session_id=str(chat_session.id),
            mode=body.mode.value,
            finish_reason=resp.finish_reason,
            usage=usage,
            classifier_usage=self._classifier_usage,
            actions=resp.actions,
            history_loaded=len(history),
            timing=TurnTiming.with_phases(
                current_turn_phases(),
                total_ms=round((time.monotonic() - started) * 1000),
                first_token_ms=events.first_token_ms if events else None,
                tool_ms=events.tool_ms if events else (),
            ),
            # Con un modelo propio, el que respondió diría si el turno era de salud.
            hide_model=has_own_model(self._llm_client, body.mode.value),
        )
        return resp

    async def crisis_turn(self, chat_session: ChatSession, body: ChatHttpRequest) -> ChatResponse:
        """Responde el turno con el protocolo de crisis, sin llamar al modelo.

        La respuesta es ``CRISIS_RESPONSE`` y nada más: el modelo no responde debajo, no
        hay tools ni búsqueda en la memoria (ni embeddings). Así el protocolo no depende
        del modo ni de que el proveedor responda, y un pedido dicho junto con una crisis
        que el detector ve («agendame… si pienso matarme antes») no se ejecuta. Lo que
        el detector no ve («agendame… porque ya no doy más», ambiguo en rioplatense) va
        al modelo, y ahí lo frena la segunda capa (``CRISIS_FRAGMENT``), que mide la
        suite de evals ``crisis``.

        Los dos turnos se persisten como cualquier otro, para que el turno siguiente
        tenga el contexto en el historial. No se encola ``consolidate_turn``: de este
        turno no se extrae memoria semántica. Al cerrar la sesión, el resumen episódico
        sí lee estos turnos, y sale marcado como sensible porque la sesión tuvo un turno
        del protocolo (``_consolidation_helpers``, ADR-030 D6).

        Si la base falla al guardar, la respuesta sale igual: las líneas de ayuda valen
        más que el historial. Se revierte la transacción (si el rollback también falla,
        se ignora) y no se loguea nada. Lo mismo si ``_persist_turns`` agota los
        reintentos por colisión de ``seq`` y devuelve ``None``: sin los turnos, no se
        commitea la sesión sola. El ``session_id`` se lee antes de tocar la base:
        después del rollback el id de la ``ChatSession`` queda expirado, y los endpoints
        usan el de la respuesta. Si la conversación era nueva, ese id no quedó guardado
        y el turno siguiente da 404, como una sesión borrada. ``finish_reason`` es
        ``"stop"``: la etiqueta de crisis no sale de este turno (ADR-030 D7).
        """
        resp = ChatResponse(
            text=CRISIS_RESPONSE,
            actions=[],
            session_id=str(chat_session.id),
            finish_reason="stop",
        )
        try:
            replaced = await self._replaced_turns(
                chat_session,
                body.drop_last_turns,
                stopped=body.text if body.replace_stopped else None,
            )
            persisted = await self._persist_turns(
                chat_session, body=body, resp=resp, replaced=replaced, log=False
            )
            if persisted is None:
                raise _TurnNotPersistedError
            await self._session.commit()
        except Exception:
            # Las líneas salen aunque falle cualquier cosa de la base, no solo SQLAlchemy.
            # Sin log a propósito (ADR-030 D7): cualquier rastro desde acá delata que el
            # turno fue de crisis. El costo es que una caída que solo pega en estos turnos
            # no se ve en operación.
            with suppress(Exception):
                await self._session.rollback()
        return resp

    async def _resolve_user_tz(self) -> str:
        """Resuelve el huso horario del usuario (``users.time_zone``) para el preámbulo.

        Lee la fila del usuario por id; si no se resuelve (caso raro: usuario borrado
        entre la auth y el turno) o el huso guardado no se reconoce, cae a ``APP_TIMEZONE``
        (``tz_or_app``). Un SELECT puntual por PK, barato.
        """
        user = await self._session.get(User, self._user_id)
        return tz_or_app(user.time_zone if user is not None else None)

    async def _record_usage(self, usage: UsageTally, *, day: date) -> None:
        """Suma el uso del turno en un savepoint propio; si falla, el turno sigue.

        El modelo ya respondió (y se pagó): un error de la base al sumar el uso (un
        timeout esperando la fila de otro turno, un deadlock) no puede costar la respuesta
        ni los turnos. Sin el savepoint, en Postgres la sentencia fallida abortaría toda
        la transacción del turno. El log lleva solo el tipo de la excepción (regla #4).
        """
        try:
            async with self._session.begin_nested():
                await LlmUsageStore(self._session).record(
                    user_id=self._user_id, day=day, tally=usage
                )
        except Exception as exc:
            logger.warning("usage record failed: %s", type(exc).__name__)

    async def has_stopped_question(self, chat_session: ChatSession, text: str) -> bool:
        """``True`` si ``replace_stopped`` con ``text`` tiene qué reemplazar en la sesión.

        Lo usa el endpoint con ``mode: "auto"``: si la pregunta detenida no llegó a guardarse,
        mandarla de nuevo es un mensaje nuevo y se clasifica.
        """
        return await self._replaced_turns(chat_session, 0, stopped=text) is not None

    async def _replaced_turns(
        self, chat_session: ChatSession, count: int, *, stopped: str | None = None
    ) -> ReplacedTurns | None:
        """El rango de turnos que reemplaza ``drop_last_turns`` en un turno sin historial.

        Lo usan el turno de crisis, que no carga el historial, y ``has_stopped_question``:
        lee solo los últimos ``2 * count`` turnos (cada intercambio son dos filas) y los
        corta igual que ``_load_history``. ``stopped`` (``replace_stopped``): el último
        intercambio, solo si su pregunta es ese texto (``split_stopped_exchange``).
        """
        if stopped is None and count <= 0:
            return None
        turns_store = ConversationTurnStore(self._session, self._user_id)
        if stopped is not None:
            turns = await turns_store.list_recent_for_session(chat_session.id, 2)
            return split_stopped_exchange(turns, stopped)[1]
        turns = await turns_store.list_recent_for_session(chat_session.id, 2 * count)
        return split_last_exchanges(turns, count)[1]

    async def _delete_replaced(self, chat_session: ChatSession, replaced: ReplacedTurns) -> None:
        """Borra de ``conversation_turns`` los turnos de la sesión en el rango ``replaced``.

        Filtra por la sesión y por el usuario del JWT (la sesión ya se resolvió para este
        usuario: una ajena da 404 antes). No commitea: lo llama ``_persist_turns`` dentro
        del savepoint del INSERT. El ``DELETE`` vive acá y no en ``ConversationTurnStore``
        porque ``app/memory/`` entero es ruta de la compuerta de tablas sagradas (el
        doctor la marca), aunque ``conversation_turns`` sea operativa; mismo criterio que
        ``app/workflows/_turn_marker.py``.
        """
        conditions = [
            ConversationTurn.user_id == self._user_id,
            ConversationTurn.session_id == chat_session.id,
            ConversationTurn.seq < replaced.stop,
        ]
        if replaced.start is not None:
            conditions.append(ConversationTurn.seq >= replaced.start)
        await self._session.execute(delete(ConversationTurn).where(*conditions))

    async def _load_history(
        self, chat_session: ChatSession, *, drop: int = 0, stopped: str | None = None
    ) -> tuple[list[ChatMessage], ReplacedTurns | None]:
        """Carga los últimos turnos previos de la sesión como historial para el modelo.

        Usa ``ConversationTurnStore.list_recent_for_session`` (acotado a nivel DB):
        solo descifra los últimos ``_HISTORY_MAX_MESSAGES`` turnos en vez de traer
        toda la sesión y cortar en Python — en sesiones largas (modo vida acumula
        turnos hasta cerrar) esto evita descifrar cientos de filas al pedo.

        En el momento en que corre (antes de ``route()``) devuelve solo los turnos de
        intercambios ANTERIORES — el turno actual se persiste DESPUÉS de ``route()``,
        así que no se duplica el mensaje en curso.

        Mapea el rol persistido (``TurnRole.USER``/``MODEL``) al rol que espera el
        modelo (``user``/``assistant``). Rol desconocido cae a ``"assistant"`` como
        fallback seguro (evita ``KeyError`` ante datos inesperados en la DB).
        ``route()`` recorta además por presupuesto de tokens. En el primer turno de la
        sesión devuelve ``[]`` (no hay turnos previos).

        ``drop`` (``drop_last_turns``): el modelo no ve los últimos ``drop``
        intercambios, que este turno reemplaza. Si alguno de esos tiene una respuesta a
        una crisis, levanta ``TurnNotReplaceableError`` antes de llamar al modelo: esa
        respuesta no se borra (ADR-038 D1). El turno de crisis no pasa por acá: reemplaza
        con otra respuesta del protocolo, así la marca queda. Se traen ``2 * drop`` mensajes de más
        para que la ventana siga teniendo hasta ``_HISTORY_MAX_MESSAGES``. Devuelve
        también el rango de ``seq`` reemplazado (``ReplacedTurns``), calculado con estas
        mismas filas: ``_persist_turns`` borra exactamente ese rango, y solo si el turno
        nuevo se guarda.

        ``stopped`` (``replace_stopped``, una pregunta detenida que se manda de nuevo):
        reemplaza el último intercambio solo si su pregunta es exactamente ese texto
        (``split_stopped_exchange``); si no, no reemplaza nada.

        Los turnos del modelo vuelven como texto, SIN ``tool_calls`` ni resultados (no
        se persisten). Lo que hicieron sus tools vuelve como una línea de registro al
        final del texto (``with_actions_line``: nombre, estado, id y efecto, sin
        contenido), así el turno siguiente sabe qué se ejecutó de verdad y no se
        disculpa por un «listo» que sí hizo. La línea sale solo de lo guardado: el
        historial queda igual byte a byte entre turnos. Nunca llega a un cliente.
        """
        turns_store = ConversationTurnStore(self._session, self._user_id)
        # list_recent_for_session hace LIMIT a nivel DB y devuelve en orden cronológico.
        extra = 1 if stopped is not None else drop
        turns = await turns_store.list_recent_for_session(
            chat_session.id, _HISTORY_MAX_MESSAGES + 2 * extra
        )
        if stopped is not None:
            kept, replaced = split_stopped_exchange(turns, stopped)
        else:
            kept, replaced = split_last_exchanges(turns, drop)
        if any(
            turn.role == TurnRole.MODEL and is_crisis_reply(turn.content)
            for turn in turns[len(kept) :]
        ):
            raise TurnNotReplaceableError
        # Un hueco de ``seq`` (p. ej. por ``drop_last_turns``) corre la grilla: la ventana
        # queda más corta o salta un bloque antes. Solo cuesta una escritura de caché.
        start = history_window_start(
            kept[-1].seq + 1 if kept else 0, max_messages=_HISTORY_MAX_MESSAGES
        )
        messages = [
            ChatMessage(
                role=_TURN_ROLE_TO_CHAT.get(turn.role, "assistant"),
                content=with_actions_line(turn.content, turn.actions),
            )
            for turn in kept[-_HISTORY_MAX_MESSAGES:]
            if turn.seq >= start
        ]
        return messages, replaced

    async def _persist_turns(
        self,
        chat_session: ChatSession,
        *,
        body: ChatHttpRequest,
        resp: ChatResponse,
        replaced: ReplacedTurns | None = None,
        log: bool = True,
    ) -> int | None:
        """Persiste el turno USER + el del MODELO (cifrados per-user) en la sesión actual.

        Es la FUENTE que el worker episódico (``consolidate_session``) lee al cerrar la
        sesión para resumir (issue #209). El content viaja cifrado per-user (regla #4) vía
        ``ConversationTurnStore``. NO se llama si el turno DEGRADÓ o si la respuesta del
        modelo quedó vacía (el caller ya chequea ``finish_reason != 'degraded' and resp.text``):
        un turno degradado/vacío no tiene una respuesta útil que valga la pena resumir. Un
        turno vacío cuyas tools dejaron un efecto llega con el acuse (#650), no vacío.

        ``seq`` POR SESIÓN (no hardcodeado): el próximo libre es ``MAX(seq)+1`` de la
        sesión (0 si está vacía). El turno user va en ``base`` y el del modelo en
        ``base+1``: secuencia monotónica alternada user/model a lo largo de la sesión.

        CONCURRENCIA (MEM-SACRED-01): ``next_seq`` y el flush del ``add`` son un TOCTOU —
        dos turnos concurrentes sobre la MISMA sesión pueden leer el mismo ``base`` y
        colisionar en ``UniqueConstraint(session_id, seq)`` al flushear. El UNIQUE es el
        **guardián de última instancia** (garantiza que no haya ``seq`` duplicados), no un
        bug a evitar: ante el ``IntegrityError`` se reintenta en un SAVEPOINT con un ``seq``
        fresco (``_PERSIST_MAX_ATTEMPTS``). Bajo READ COMMITTED el retry re-lee ``MAX(seq)``
        viendo el turno concurrente ya commiteado, así obtiene el próximo libre. Si tras
        todos los intentos sigue colisionando (carga concurrente extrema), se degrada
        loguenado SOLO el conteo (regla #4): el turno ya respondió, no devolvemos 500 con
        la respuesta en mano por no poder persistir el transcript.

        El turno del modelo guarda además lo que hicieron sus tools (``compact_actions``:
        nombre, estado, id y efecto, sin contenido), que ``_load_history`` le devuelve al
        modelo en los turnos siguientes.

        ``replaced`` (``drop_last_turns``): se borra ese rango en el MISMO savepoint que
        el INSERT, así una tentativa que colisiona revierte también el borrado y, si se
        agotan los intentos, no se pierde ningún intercambio. El ``seq`` nuevo arranca en
        ``replaced.stop`` como mínimo: un ``seq`` borrado nunca se reusa, porque la
        consolidación encolada de un turno borrado busca su fila por ``seq``. Lo que dejaron
        hecho las tools de los turnos borrados (``replaced.actions``, #632: el efecto neto
        por fila, con tope) se guarda adelante de las acciones del turno nuevo: el registro
        sigue a los efectos, que no se borran, así un segundo «Repetir» lo vuelve a
        encontrar y los turnos siguientes lo ven en el historial. Las acciones nuevas van
        tal cual, para que el historial diga lo que hizo esta versión; el «Repetir»
        siguiente vuelve a juntar todo por fila.

        Returns:
            El ``seq`` del turno del usuario (el del modelo es ``seq + 1``), o ``None`` si
            no se pudo persistir. La consolidación lo usa para marcar el turno como
            consolidado y que una re-entrega del broker no duplique memoria.
        """
        turns_store = ConversationTurnStore(self._session, self._user_id)
        carried = replaced.actions if replaced is not None else ()
        actions = [*carried, *(compact_actions(resp.actions) or ())] or None
        for attempt in range(_PERSIST_MAX_ATTEMPTS):
            try:
                # Savepoint: aísla el INSERT de los 2 turnos para poder revertir SOLO esta
                # tentativa ante una colisión y reintentar, sin envenenar la transacción del
                # turno (un IntegrityError sin savepoint aborta toda la transacción en PG).
                async with self._session.begin_nested():
                    base = await turns_store.next_seq(chat_session.id)
                    if replaced is not None:
                        await self._delete_replaced(chat_session, replaced)
                        base = max(base, replaced.stop)
                    await turns_store.add(
                        ConversationTurnCreate(
                            session_id=chat_session.id,
                            role=TurnRole.USER,
                            content=body.text,
                            seq=base,
                        )
                    )
                    await turns_store.add(
                        ConversationTurnCreate(
                            session_id=chat_session.id,
                            role=TurnRole.MODEL,
                            content=resp.text,
                            seq=base + 1,
                            actions=actions,
                        )
                    )
                return base
            except IntegrityError:
                # Colisión de ``seq`` con un turno concurrente (TOCTOU). El ``async with``
                # ya revirtió el savepoint; reintentar con ``next_seq`` fresco.
                # ``log=False`` en el turno de crisis: ni este aviso sale (ADR-030 D7).
                if attempt + 1 >= _PERSIST_MAX_ATTEMPTS and log:
                    logger.warning(
                        "persist_turns: colisión de seq tras %d intentos; turno no "
                        "persistido (sin datos de usuario)",
                        _PERSIST_MAX_ATTEMPTS,
                    )
        return None

    async def _enqueue_consolidation(
        self,
        chat_session: ChatSession,
        *,
        body: ChatHttpRequest,
        resp: ChatResponse,
        turn_seq: int | None,
        previous_reply: str | None = None,
    ) -> None:
        """Encola ``consolidate_turn`` DESPUÉS del commit (M10 Ola 0), best-effort.

        Encola si el modelo del modo escribe memoria (``writes_memory``: agente=True,
        conversacional=False) y el turno NO degradó. En un modo que no escribe, solo si la
        persona pide recordar algo o ``previous_reply`` (lo que Ynara dijo justo antes)
        ofrecía recordarlo (``_asks_to_remember``), y nunca si la respuesta atiende una
        crisis: el modelo del chat sigue sin escribir, escribe el worker.

        ``finish_reason 'degraded'`` lo produce el fallback de ``route()`` (error LLM) o un
        ``CompletionResult`` degradado (cadena principal → respaldo agotada); en ambos casos
        NO consolidamos. Tampoco un turno que el proveedor rechazó (``'content_filter'``,
        ADR-031 D7): el texto que se muestra es el acuse o el fallback, no una respuesta del
        modelo. Un turno con ``'max_iterations'`` NO es degradado y SÍ consolida.

        Fail-open (doctrina del stack): ``.delay()`` publica al broker Redis de forma
        SÍNCRONA; si Redis está caído tira ``OperationalError`` / ``ConnectionError`` /
        errores de kombu. El turno YA está commiteado: un fallo del enqueue NO debe devolver
        500 con el turno persistido. La consolidación es eventual, así que perder un enqueue
        es degradación aceptable. Capturamos AMPLIO (``Exception``) porque ``.delay()`` puede
        tirar varios tipos, y logueamos SOLO ``type(exc).__name__`` (regla #4: jamás payload /
        args / str(exc)).

        ``turn_seq`` es el ``seq`` del turno del usuario que devolvió ``_persist_turns``
        (``None`` si no se persistió): el worker marca ese turno como consolidado para que
        una re-entrega del mensaje no duplique memoria.
        """
        writes_memory = load_llm_config().model_for_mode(body.mode.value).writes_memory
        if resp.finish_reason in _NO_CONSOLIDATION_REASONS:
            return
        if not writes_memory and (
            not _asks_to_remember(body.text, previous_reply) or is_crisis_reply(resp.text)
        ):
            return
        if turn_seq is None:
            logger.warning(
                "consolidate_turn skipped: turno no persistido session=%s",
                chat_session.id,
            )
            return
        try:
            consolidate_turn.delay(
                user_id=str(self._user_id),
                session_id=str(chat_session.id),
                turn_seq=turn_seq,
                mode=body.mode.value,
                enqueued_at=datetime.now(UTC).isoformat(),
            )
        except Exception as exc:  # best-effort: el broker caído NO rompe el turno.
            logger.warning("consolidate_turn enqueue failed: %s", type(exc).__name__)
