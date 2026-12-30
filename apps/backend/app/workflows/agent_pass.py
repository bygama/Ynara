"""Pasada ASÍNCRONA del agente (alias ``agente``) sobre el turno conversado (Fase E,
ADR-021; MULTI-TOOL desde Fase D1).

⚠️ DORMANT (ADR-022): bajo la config de modos actual NADIE encola esta task. El
tool-loop SÍNCRONO del chat de producción (``ChatService.run_turn`` →
``app/llm/context.py`` con ``build_chat_tool_registry``) ahora ejecuta las tools de
agente (``calendar``/``task``) al instante, atómicas con el commit del turno, así que
``ChatService`` ya NO encola ``agent_turn_pass`` (seguir haciéndolo dispararía el
agente DOS veces por turno). La task se MANTIENE registrada
(``app/workflows/__init__.py`` + ``tests/workers/test_task_registration.py``) y
funcional: queda reservada para una futura pasada de agente en los modos del alias
``conversacional`` (donde el modelo conversacional NO llama tools inline y conviene
una pasada del agente por detrás). NO borrarla.

"agente por detrás del conversacional": el usuario conversa con el modelo
conversacional (respuesta rápida en streaming); ESTA task corre por detrás, async, y
a partir de lo conversado **acciona las tools del agente** que el modo habilita: hoy
**agenda eventos** (``calendar``) y **crea tareas/pendientes** (``task``); en fases
futuras, más namespaces. Espejo EXACTO de ``consolidate_turn``
(``app/workflows/consolidation.py``):

1. Gate config-driven: solo acciona si el modo habilita ALGUNA tool de agente
   accionable (``calendar`` o ``task``) en ``tools_enabled``. ``_async_agent_pass``
   RE-CHEQUEA el gate de forma defensiva (un payload viejo / cambio de config entre
   un eventual enqueue y el run no debe accionar en un modo que ya no habilita esas
   tools). NOTA (ADR-022): bajo la config de modos actual NADIE encola esta task —
   ``ChatService`` ya NO lo hace (las tools corren síncronas en el chat). El gate sigue
   acá para cuando se reactive (modos del alias conversacional).
2. Pensada para correr FUERA del path de respuesta (worker Celery, async). HOY está
   dormant (sin encolador). Si se reactiva, el efecto (escribir ``calendar_events`` /
   ``tasks``) ocurriría acá, en el worker, async.
3. Responsabilidad ÚNICA: tools/acciones (calendar + task). NO toca memoria — eso es
   ``consolidate_turn``, una task separada gateada por ``writes_memory`` (ADR-021
   D3: memoria y tools se operan/escalan/reintentan por separado).
4. Serialización 100% JSON: la firma es solo strings/primitivos. El worker
   RECONSTRUYE sus deps in-process desde ``get_settings()``. El engine de DB usa
   ``NullPool`` obligatorio (igual que la consolidación, decisión #4).
5. IDEMPOTENCIA (ADR-021): la pasada NO debe duplicar acciones ante un reintento de
   Celery. La estrategia es **idempotencia de la tool**: cada tool real deduplica por
   su tupla natural (``calendar.create_event`` por ``(user_id, title, start_at,
   duration_min)``; ``task.create_task`` por ``(user_id, title, scheduled_at,
   duration_min)``), así
   re-correr el mismo turno → la misma tool call → no crea la acción dos veces. Sumado
   al at-most-once del broker (``task_acks_late=False``), un pendiente/evento
   conversado se acciona una sola vez. ``MAX_TOOL_ITERATIONS`` (5) acota el loop.
6. Ningún dato de usuario a logs (regla #4a): el turno pasa por Redis/worker y
   viaja al proveedor de IA solo para la inferencia; solo se loguea el conteo de
   acciones y el tipo de excepción.

DISEÑO MULTI-TOOL (Opción A, escalable): en vez de hardcodear UN registry de
calendar, ``_AGENT_TOOL_BUILDERS`` mapea ``namespace -> builder(session, user_id) ->
ToolRegistry``. Ese mapping y ``_build_agent_registry`` viven ahora en el hogar
canónico ``app/llm/tools/agent_registry.py`` (capa ``llm.tools``, para que el chat de
producción los reuse sin importar workflows); acá se IMPORTAN, con el mismo
comportamiento. La pasada construye SOLO los registries de los namespaces que el modo
habilita (la intersección de ``_AGENT_TOOL_BUILDERS`` con ``mode_cfg.tools_enabled``)
y los combina en UN ``ToolRegistry`` (las tools no colisionan: ``calendar.*`` vs
``task.*``). ``specs_for(enabled)`` filtra por namespace → si un modo tiene
``calendar`` pero no ``task``, las task specs no se mandan al modelo. Agregar una tool
de agente nueva es agregar una entrada al mapping + el namespace al ``tools_enabled``
del modo. El gate sigue siendo ``tools_enabled`` del modo (config-driven, ADR-021).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.llm.clients.base import LLMClient
from app.llm.clients.factory import build_llm_client
from app.llm.config import load_llm_config
from app.llm.model_routing import resolve_model
from app.llm.prompts.datetime_context import build_now_preamble, current_now
from app.llm.schemas import ChatMessage
from app.llm.tool_loop import run_tool_loop

# ``_AGENT_TOOL_BUILDERS`` / ``_build_agent_registry`` viven ahora en el hogar canónico
# (``app/llm/tools/agent_registry.py``, capa ``llm.tools``): el chat de producción los
# reusa sin importar este módulo de workflows (capa equivocada + riesgo de ciclo
# Celery↔router). Acá se IMPORTAN: la pasada async los sigue usando con el mismo
# comportamiento que cuando se definían localmente.
from app.llm.tools.agent_registry import _AGENT_TOOL_BUILDERS, _build_agent_registry
from app.llm.usage import MeteredClient, UsageTally
from app.services.usage import usage_day
from app.workers.celery_app import celery_app
from app.workflows._engine import record_usage_apart, worker_session

logger = logging.getLogger(__name__)

__all__ = ["_AGENT_TOOL_BUILDERS", "_build_agent_registry", "agent_turn_pass"]

# Cuerpo ESTÁTICO del system prompt de la pasada del agente. NO es el prompt
# conversacional del modo (ese lo usa el modelo conversacional para hablar): este
# instruye al agente a OBSERVAR lo conversado y ACCIONAR las tools si corresponde, sin
# charlar. No depende del usuario. El system REAL que llega al modelo se arma por-run en
# ``_build_agent_pass_system`` agregando después el preámbulo de fecha/hora actual (para
# resolver "mañana", "el lunes", etc.); por eso esto es el cuerpo, no el system final.
# S105: NO es un secreto — es el system prompt del agente (el nombre contiene
# "SYSTEM" y dispara el falso positivo de hardcoded-password).
_AGENT_PASS_SYSTEM_BODY = (
    "Sos el agente de Ynara que trabaja por detrás de la conversación. "  # noqa: S105
    "Recibís un turno ya conversado (mensaje del usuario + respuesta del asistente). "
    "Tu tarea es ACCIONAR lo que se haya acordado o pedido usando las tools disponibles: "
    "si el turno implica un evento concreto (con fecha/hora), usá la tool "
    "calendar.create_event con título, start_at (ISO 8601 con huso) y duración en "
    "minutos. Si el turno implica una tarea o pendiente concreto, usá la tool "
    "task.create_task con título (y scheduled_at en ISO 8601 con huso si tiene día; "
    "el día va ahí y no en el título). "
    "Si no hay nada para accionar, no llames ninguna tool y respondé vacío. "
    "No inventes acciones que no estén en lo conversado. No converses con el usuario: "
    "solo accionás las tools."
)

# Texto de fallback del tool loop. Esta pasada NO surfacea texto al usuario (el
# resultado son las acciones persistidas, ADR-021 D4), así que el fallback es
# irrelevante de cara al usuario; existe solo para satisfacer el contrato del loop.
_FALLBACK_TEXT = "(agente: sin acción)"


def _build_agent_llm(settings: Settings) -> LLMClient:
    """Construye el cliente LLM para la pasada del agente (alias ``agente``).

    Delega en la factory (``build_llm_client``), igual que la consolidación: respeta
    ``LLM_BACKEND`` (dev/test -> ``FakeLlmClient``; ``api``/prod -> los proveedores
    de ``LLM_PROVIDERS``). El gate fake-vs-real vive en un solo lugar (la factory); la
    pasada no lo re-chequea.
    """
    return build_llm_client(settings, load_llm_config())


def _build_turn_message(user_msg: str, model_response: str) -> str:
    """Arma el ``user`` message del loop: el turno conversado, para que el agente lo lea.

    NO se loguea (es contenido del usuario, regla #4a): solo viaja al proveedor de IA,
    para la inferencia.
    """
    return f"Usuario: {user_msg}\nAsistente: {model_response}"


def _build_agent_pass_system() -> list[ChatMessage]:
    """Arma el system REAL de la pasada: cuerpo fijo y preámbulo de fecha/hora.

    Se construye POR-RUN (no como constante estática) porque suma el preámbulo de
    fecha/hora actual (``current_now()`` lee el reloj acá una sola vez). Sin esto, el
    agente NO podía resolver "mañana"/"el lunes" y pedía la fecha en vez de agendar
    (gap E2E). El huso es el de la app (Argentina), el mismo que usa el router. Mismo
    orden que el router: el cuerpo fijo primero y el preámbulo (cambia cada minuto) al
    final, para que la cache de prefijos del proveedor reuse el cuerpo. Van en dos
    mensajes ``system`` (ADR-031 D6): el primero lleva ``cache_breakpoint`` y el cliente
    de Anthropic lo cachea; el de Chat Completions los vuelve a unir con una línea en
    blanco.
    """
    now_preamble = build_now_preamble(current_now())
    return [
        ChatMessage(role="system", content=_AGENT_PASS_SYSTEM_BODY, cache_breakpoint=True),
        ChatMessage(role="system", content=now_preamble),
    ]


async def _run_agent_pass_in_db(
    *,
    session: AsyncSession,
    user_id: UUID,
    enabled_namespaces: list[str],
    model: str,
    user_msg: str,
    model_response: str,
    thinking: bool | None,
    llm_client: LLMClient,
) -> int:
    """Núcleo de la pasada sobre una ``session`` ya abierta. Retorna #acciones ejecutadas.

    Construye el registry COMBINADO de las tools de agente que el modo habilita
    (``enabled_namespaces``: intersección de ``_AGENT_TOOL_BUILDERS`` con
    ``tools_enabled``), arma ``messages = [system, turno]`` y corre ``run_tool_loop``
    con las specs de esos namespaces. Las tool calls que el modelo emita se ejecutan
    (creando eventos/tareas reales, idempotentes). NO commitea: el commit lo da el
    caller (``worker_session`` en prod, o el fixture en tests).
    """
    agent_reg = _build_agent_registry(session, user_id, enabled_namespaces)
    specs = agent_reg.specs_for(enabled_namespaces)

    messages = [
        *_build_agent_pass_system(),
        ChatMessage(role="user", content=_build_turn_message(user_msg, model_response)),
    ]

    # registries = (agent_reg, None): el registry combinado tiene TODAS las tools de
    # agente habilitadas. El loop ejecuta cada tool call vía ese registry real.
    usage = UsageTally()
    result = await run_tool_loop(
        llm_client=MeteredClient(llm_client, usage),
        model=model,
        messages=messages,
        specs=specs,
        registries=(agent_reg, None),
        thinking=thinking,
        fallback_text=_FALLBACK_TEXT,
    )
    # La pasada suma al uso del día del usuario (y a su tope), como el turno.
    await record_usage_apart(
        session, user_id=user_id, tally=usage, day=usage_day(datetime.now(UTC))
    )
    return len(result.actions)


async def _async_agent_pass(
    *,
    user_id: str,
    session_id: str,
    user_msg: str,
    model_response: str,
    mode: str,
    # Inyectables para tests (None => construir desde get_settings())
    settings: Settings | None = None,
    llm_client: LLMClient | None = None,
    # session inyectable para tests de integración (evita crear engine nuevo)
    session: AsyncSession | None = None,
) -> int:
    """Núcleo async de la pasada del agente; retorna la cantidad de acciones ejecutadas.

    Gate (ADR-021 D2/D5, config-driven): se corre SOLO si el modo habilita ALGUNA tool
    de agente accionable (``calendar`` o ``task``, las claves de
    ``_AGENT_TOOL_BUILDERS``) en ``tools_enabled``. Si no, retorna 0 sin tocar nada (un
    modo sin esas tools no acciona). El gate se re-evalúa acá de forma defensiva: el
    caller ya filtra, pero un payload viejo / cambio de config no debe accionar en un
    modo que ya no habilita esas tools. Las tools que SÍ se mandan al modelo son la
    intersección del modo con ``_AGENT_TOOL_BUILDERS`` (un modo con ``calendar`` pero
    sin ``task`` no ve las task specs).

    Si ``session`` se inyecta (tests), se usa directamente y NO se crea engine ni se
    commitea (el fixture controla el ciclo de vida). Si es ``None`` (worker Celery en
    prod), se construye el engine con ``NullPool`` (decisión #4), se abre la sesión,
    se commitea y se dispone el engine.

    El alias del modelo del modo se resuelve de la config; ``thinking`` pide razonar
    (``True``) porque el agente planifica tool calls — el alias ``agente`` tiene rol
    ``agent``, mismo criterio que el router. Es intencion (ADR-028 D3): el cliente
    pide esfuerzo de razonamiento solo si el proveedor lo soporta.
    """
    cfg = settings or get_settings()
    runtime = load_llm_config()

    mode_cfg = runtime.modes.get(mode)
    # Gate: modo desconocido -> no-op. Si el modo existe, los namespaces accionables
    # son la intersección de los builders con su ``tools_enabled``; si esa intersección
    # es vacía (ninguna tool de agente habilitada), no-op (no se acciona).
    if mode_cfg is None:
        return 0
    enabled_namespaces = [ns for ns in _AGENT_TOOL_BUILDERS if ns in mode_cfg.tools_enabled]
    if not enabled_namespaces:
        return 0

    model_cfg = runtime.model_for_mode(mode)
    # El agente piensa para planificar tool calls (rol agent), igual que el router.
    thinking = model_cfg.role == "agent"

    uid = UUID(user_id)
    effective_llm = llm_client or _build_agent_llm(cfg)
    # La clave del modo, no ``consolidacion``: acciona con las tools de ese modo (ADR-044).
    model = resolve_model(
        effective_llm, key=mode, alias=model_cfg.alias, texts=[user_msg, model_response]
    )

    if session is not None:
        # Modo test: usar la sesión inyectada, sin engine ni commit (lo controla el fixture).
        return await _run_agent_pass_in_db(
            session=session,
            user_id=uid,
            enabled_namespaces=enabled_namespaces,
            model=model,
            user_msg=user_msg,
            model_response=model_response,
            thinking=thinking,
            llm_client=effective_llm,
        )

    # Modo producción: engine NullPool efímero; worker_session commitea al salir del
    # bloque y dispone el engine (decisión #4 centralizada en _engine.py).
    async with worker_session(cfg) as db_session:
        return await _run_agent_pass_in_db(
            session=db_session,
            user_id=uid,
            enabled_namespaces=enabled_namespaces,
            model=model,
            user_msg=user_msg,
            model_response=model_response,
            thinking=thinking,
            llm_client=effective_llm,
        )


@celery_app.task(bind=True, name="workflows.agent_turn_pass")
def agent_turn_pass(
    self,  # bind=True, self no se usa (sin retry manual; at-most-once + tool idempotente)
    *,
    user_id: str,
    session_id: str,
    user_msg: str,
    model_response: str,
    mode: str,
) -> None:
    """Task Celery: pasada async del agente que agenda lo conversado (Fase E, ADR-021).

    Firma 100% strings/primitivos (``task_serializer='json'``). NUNCA cruza el wire
    un ``AsyncSession``, un ``LLMClient``, un ``UUID`` ni un store.

    El cuerpo async se corre con ``asyncio.run`` (worker prefork de Celery). Todo el
    bloque se envuelve en ``try/except``: un fallo NO tumba el worker (loguea un
    mensaje SIN el contenido del usuario, regla #4: solo ``type(exc).__name__``).

    Args:
        user_id: UUID del usuario como string (JSON-safe).
        session_id: ``str(ChatSession.id)`` (id real de la sesión). Hoy la pasada de
            calendar no lo necesita como FK (los eventos se atan al ``user_id``); se
            propaga para trazabilidad y para fases futuras (reminders ligados a la
            sesión). NO se loguea su contenido (es un identificador, no PII).
        user_msg: Mensaje del usuario (NO se loguea, regla #4a).
        model_response: Respuesta del modelo (NO se loguea, regla #4a).
        mode: Modo activo de la sesión (gatea calendar via ``tools_enabled``).
    """
    try:
        actions = asyncio.run(
            _async_agent_pass(
                user_id=user_id,
                session_id=session_id,
                user_msg=user_msg,
                model_response=model_response,
                mode=mode,
            )
        )
        logger.info(
            "agent_turn_pass: user=%s session=%s actions=%d",
            user_id,
            session_id,
            actions,
        )
    except Exception as exc:
        # Regla: el worker NUNCA muere por un fallo de la pasada del agente.
        # regla #4: logger.error (NO logger.exception): el traceback / str(exc) podría
        # arrastrar contenido de usuario a los logs. Se loguea solo el TIPO de excepción.
        logger.error(
            "agent_turn_pass: fallo user=%s session=%s: %s (sin datos de usuario)",
            user_id,
            session_id,
            type(exc).__name__,
        )
