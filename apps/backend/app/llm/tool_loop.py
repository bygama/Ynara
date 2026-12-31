"""Tool loop del router LLM (M8 Ola 1).

Ejecuta iteraciones de llamada al LLM + ejecucion de tools hasta que el
modelo termina (finish_reason in {'stop','length','degraded','content_filter'}) o se agotan
las iteraciones del guard (MAX_TOOL_ITERATIONS).

Notas y limitaciones conocidas:
- El ``ChatMessage`` de assistant SI preserva ``tool_calls`` (M9): Chat Completions
  lo necesita para correlacionar cada respuesta ``role='tool'`` con su llamada
  (``tool_call_id``) en multi-turn. Con FakeLlmClient es inocuo; la correlacion
  contra cada proveedor real todavia no esta validada E2E.
- No hay historial multi-turno persistido: cada llamada a ``run_tool_loop``
  parte de los mensajes que recibe (system + user). El historial vivo de la
  sesion sigue siendo trabajo posterior (no lo entrega M9).

Streaming real (#598): con ``events`` (``/v1/chat/stream``), cada llamada al modelo va
por ``stream`` (``stream_completion``) y el texto sale a medida que llega, en todas las
vueltas: no se sabe de antemano cual es la que responde con texto. Una vuelta con tools
corre igual que sin streaming una vez cerrado su stream, y cada tool emite un ``step``
al arrancar y al terminar. El texto que el modelo escribe antes de llamar una tool (sus
notas de trabajo: «Sin hora, va a las 09:00.») no es la respuesta y no se guarda
(ADR-040): sale en vivo, porque no se sabe que viene una tool hasta que el modelo la pide,
y antes de ejecutarla se retira con ``discard``. El modelo si lo ve en el historial de la vuelta.
Con ``events`` o sin ellos (``/v1/chat``), el texto final es el de la ultima vuelta.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.llm.actions_line import strip_actions_lines
from app.llm.clients.factory import PROVIDER_TOTAL_BUDGET_S
from app.llm.errors import LlmError, ModelNotServedError
from app.llm.schemas import ChatMessage, CompletionResult, ToolCall, ToolChoice, ToolSpec
from app.llm.tools.base import tool_error
from app.llm.tools.duplicates import similar_title
from app.llm.tools.registry import ToolRegistry
from app.llm.turn_events import StepStatus, TurnEvents, stream_completion

logger = logging.getLogger(__name__)

MAX_TOOL_ITERATIONS: int = 5

# Tope de tool_calls a ejecutar en TODO el turno, sumando las vueltas (ADR-039 D3). Las
# que pasan el tope no se ejecutan y reciben un ``tool_error`` (ADR-031 D5: el turno del
# assistant queda con TODAS sus calls, como lo devolvio el proveedor, y cada una necesita
# su resultado). Agotado el tope, el loop pide la respuesta final sin dejar llamar tools.
# Acota el costo de un turno patologico (modelo en loop emitiendo decenas de calls) sin
# cambiar el camino feliz, donde un turno trae pocas calls.
# Un freno (``confirmation_required``: no hizo nada) no lo gasta: cinco fechas de algo que ya
# existe son cinco frenos y cinco altas.
MAX_TOOL_CALLS_PER_TURN: int = 8

# Tope duro, con los frenos incluidos: un modelo que repite uno no sigue para siempre.
MAX_TOOL_RUNS_PER_TURN: int = 2 * MAX_TOOL_CALLS_PER_TURN

# ``finish_reason`` del turno que agoto el tope de tools sin una respuesta final.
_TOOL_CALL_LIMIT_REASON = "tool_call_limit"

# Tope de bytes del JSON de UN resultado de tool antes de inyectarlo en el historial de
# mensajes del LLM. Defensa en profundidad sobre el cap por-tool (las list tools ya acotan
# filas con ``AGENT_LIST_RESULT_LIMIT``): cualquier resultado anormalmente grande (una tool
# futura sin cap, o un dict patologico) NO inunda el context window. Si se excede, el
# resultado recorta sus listas del primer nivel y dice cuanto omitio (ADR-039 D4); solo si no
# tiene listas o no alcanza se reemplaza por un ``tool_error`` estructurado. El cap es
# generoso (32KB) para no truncar listas legitimas dentro del ``AGENT_LIST_RESULT_LIMIT``.
TOOL_RESULT_MAX_BYTES: int = 32_768

# El modelo rechazo responder (``refusal`` de la Messages API, ADR-031 D7). Corta la
# vuelta, no dispara la confirmacion forzada (se rechazaria igual) y su texto parcial y
# su razonamiento se descartan.
_REFUSAL_REASON = "content_filter"

# finish_reason que indica que el loop debe terminar (con o sin tool_calls).
_TERMINAL_REASONS = frozenset({"stop", "length", "degraded", _REFUSAL_REASON})

# Motivos tras los que no se fuerza la confirmacion: el rechazo se repetiria, y el tope de
# tools ya hizo su llamada final sin tools.
_NO_RESCUE_REASONS = frozenset({_REFUSAL_REASON, _TOOL_CALL_LIMIT_REASON})
# Motivos con los que un texto vacio no se cubre con el acuse «Listo, hecho.»: el modelo
# no termino lo que estaba haciendo.
_NO_ACK_REASONS = frozenset({"max_iterations", _TOOL_CALL_LIMIT_REASON})

# Ack determinista cuando el modelo EJECUTO tools pero no devolvio texto en lenguaje
# natural (ni siquiera tras la completion forzada): el usuario no debe ver el
# ``fallback_text`` generico (lee como error) tras una accion exitosa. Solo se usa si
# hay ``actions``; una respuesta vacia SIN acciones cae al ``fallback_text``.
_ACTIONS_DONE_TEXT: str = "Listo, hecho."

# Texto cuando se agoto el tope de tools del turno, la respuesta final vino vacia y alguna
# tool salio bien (ADR-039 D3): no dice que termino ni que salio todo bien (puede haber
# fallas), manda a las filas de acciones, que muestran el resultado de cada una.
_CAP_REACHED_TEXT: str = "Hice lo que pude con esto; abajo está el detalle."


# Texto cuando la respuesta vino vacía y algo se hizo, pero un freno quedó sin resolver.
_PARTLY_DONE_TEXT: str = "Una parte quedó sin hacer; abajo está lo que sí hice."


def effects_ack_text(finish_reason: str, actions: Sequence[Mapping[str, object]] = ()) -> str:
    """Texto de un turno que quedó sin texto pero con efectos que quedan (#650).

    Mismo criterio que el cierre del loop: el acuse solo si el modelo terminó y no quedó un
    freno sin resolver; si lo cortó un tope (iteraciones o tools), la línea neutra que manda a
    las filas de acciones.
    """
    if _left_undone(actions):
        return _PARTLY_DONE_TEXT
    return _CAP_REACHED_TEXT if finish_reason in _NO_ACK_REASONS else _ACTIONS_DONE_TEXT


@dataclass(frozen=True)
class ToolLoopResult:
    """Resultado inmutable del tool loop (reemplaza la 4-tupla mixta previa).

    Contenedor con campos nombrados (coding-style del repo) en vez de una tupla
    posicional:

    - ``text``: respuesta final (nunca vacia): el texto del modelo; si hubo tools sin
      texto y el turno corto limpio, ``_ACTIONS_DONE_TEXT``; si no, ``fallback_text``.
    - ``actions``: tools ejecutadas, en orden, como dicts
      ``{'id', 'name', 'arguments', 'result'}``.
    - ``finish_reason``: ``finish_reason`` del ultimo ``CompletionResult`` procesado,
      o ``'max_iterations'`` si se agoto el guard sin converger.
    - ``reasoning``: razonamiento del modelo (canal ``reasoning`` SEPARADO de cada
      ``CompletionResult``) acumulado y concatenado a lo largo de TODAS las iteraciones
      del loop, igual que ``actions``. ``None`` si ninguna iteracion expuso razonamiento
      (thinking off, o modelo sin canal de razonamiento). Aditivo: los consumidores que
      lo ignoran no cambian.
    """

    text: str
    actions: list[dict[str, object]]
    finish_reason: str
    reasoning: str | None = None


def _is_stop(result: object) -> bool:
    """Una tool que no hizo nada y espera que le confirmen o le repitan la llamada."""
    return isinstance(result, Mapping) and result.get("status") == "confirmation_required"


def _acknowledged(actions: Sequence[Mapping[str, object]]) -> bool:
    """Si un turno sin texto se puede cerrar con un acuse: alguna tool salió bien.

    Con un freno tiene que haber otra que sí cambió algo: haber mirado la agenda antes no
    alcanza para decir que se hizo.
    """
    results = [r for a in actions if isinstance(r := a["result"], Mapping) and "error" not in r]
    if not any(map(_is_stop, results)):
        return bool(results)
    return any(
        r.get("created") is True
        or r.get("changed") is True
        or r.get("status") == "ok"
        or "deleted" in r
        for r in results
    )


def _targets(action: Mapping[str, object]) -> set[str]:
    """Los ids que tocó una acción: el que recibió y el de la fila que cambió o borró."""
    arguments, result = action["arguments"], action["result"]
    ids: set[object] = set()
    if isinstance(arguments, Mapping):
        ids |= {value for key, value in arguments.items() if str(key).endswith("id")}
    if isinstance(result, Mapping):
        rows = (result, result.get("target"), result.get("deleted"))
        ids |= {row.get("id") for row in rows if isinstance(row, Mapping)}
    return {str(value) for value in ids if value is not None}


def _shown(stop: Mapping[str, object]) -> set[str]:
    """Los ids de las filas que mostró un freno."""
    result = stop["result"]
    lists = result.values() if isinstance(result, Mapping) else ()
    rows = [row for value in lists if isinstance(value, list) for row in value]
    return {str(row.get("id")) for row in rows if isinstance(row, Mapping)}


def _left_undone(actions: Sequence[Mapping[str, object]]) -> bool:
    """Si quedó un freno que ninguna llamada posterior resolvió.

    Lo resuelve repetir la llamada, o tocar una de las filas que mostró. Una llamada resuelve
    un solo freno: dos frenadas y una hecha dejan una sin hacer.
    """
    used: set[int] = set()
    for at, stop in enumerate(actions):
        if not _is_stop(stop["result"]):
            continue
        rest = actions[at + 1 :]
        if any(_is_stop(a["result"]) and _same_call(a, stop) for a in rest):
            # Repetida, con o sin ``confirmed``, y frenada de nuevo: decide la última.
            continue
        solving = [
            later
            for later, action in enumerate(rest, at + 1)
            if later not in used and _solves(action, stop)
        ]
        if not solving:
            return True
        # Primero la que hizo justo lo pedido: tocar otra de las filas puede resolver otro freno.
        used.add(next((i for i in solving if _same_target(actions[i], stop)), solving[0]))
    return False


def _same_call(one: Mapping[str, object], other: Mapping[str, object]) -> bool:
    return one["name"] == other["name"] and _request(one) == _request(other)


def _request(action: Mapping[str, object]) -> object:
    arguments = action["arguments"]
    if not isinstance(arguments, Mapping):
        return arguments
    return {key: value for key, value in arguments.items() if key != "confirmed"}


def _same_target(one: Mapping[str, object], other: Mapping[str, object]) -> bool:
    """El mismo id en un cambio o un borrado; un título parecido en un alta."""
    if one["name"] != other["name"]:
        return False
    title, other_title = _title(one), _title(other)
    if title and other_title and not _targets(other):
        return similar_title(title, other_title)
    return bool(_targets(one) & _targets(other))


def _title(action: Mapping[str, object]) -> str:
    arguments = action["arguments"]
    if not isinstance(arguments, Mapping):
        return ""
    return str(arguments.get("title") or arguments.get("text") or "")


def _solves(action: Mapping[str, object], stop: Mapping[str, object]) -> bool:
    """Si esa acción hizo lo que ``stop`` dejó pendiente."""
    result = action["result"]
    if not isinstance(result, Mapping) or "error" in result or _is_stop(result):
        return False
    return _same_target(action, stop) or bool(_targets(action) & _shown(stop))


async def _execute_anywhere(
    name: str,
    args: dict[str, object],
    registries: tuple[ToolRegistry, ToolRegistry | None],
) -> dict[str, object]:
    """Busca ``name`` en cada registry no-None y ejecuta la primera que lo tenga.

    Si ninguna lo tiene, devuelve ``tool_error('unknown_tool', ...)``.
    La ejecucion ya esta blindada en ``ToolRegistry.execute``: nunca propaga
    excepcion, devuelve ``tool_error('execution_error', ...)`` si falla.

    Args:
        name: Nombre de la tool (``namespace.action``).
        args: Argumentos ya parseados de la tool call.
        registries: Tupla (default_registry, memory_registry|None).

    Returns:
        Dict de resultado de la tool (o de error estructurado).
    """
    for reg in registries:
        if reg is not None and reg.has(name):
            return await reg.execute(name, args)
    return tool_error("unknown_tool", f"tool desconocida: {name}")


async def _call_model(
    llm_client: object,
    events: TurnEvents | None,
    *,
    model: str,
    messages: list[ChatMessage],
    tools: list[ToolSpec] | None,
    thinking: bool | None,
    tool_choice: ToolChoice | None = None,
    budget_s: float | None = None,
    backup_model: str | None = None,
) -> CompletionResult:
    """Una llamada al modelo: ``complete`` sin ``events``, ``stream`` con ellos.

    ``tool_choice`` viaja solo si se pide (la confirmación forzada): el resto de las
    llamadas mandan los mismos argumentos que antes del streaming real, que es lo que
    compara el runner de evaluación (``tests/evals/test_route_drift.py``). Lo mismo
    ``budget_s``, lo que le queda al turno para que el modelo base empiece a contestar, y
    ``backup_model``, el que se pide si este falla.
    """
    request: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "tools": tools,
        "thinking": thinking,
    }
    if tool_choice is not None:
        request["tool_choice"] = tool_choice
    if backup_model is not None:
        request["backup_model"] = backup_model
    if events is None:
        if budget_s is not None:
            request["budget_s"] = budget_s
        result = await llm_client.complete(**request)
    else:
        result = await stream_completion(llm_client, events, start_within_s=budget_s, **request)
    # Si el modelo imitó la línea del registro de acciones, se saca acá: un texto que era
    # solo esa línea queda vacío y cae al rescate o al acuse, como cualquier texto vacío.
    text = strip_actions_lines(result.text)
    return result if text == result.text else result.model_copy(update={"text": text})


async def _call_with_backup(
    llm_client: object,
    events: TurnEvents | None,
    *,
    model: str,
    backup_model: str,
    **request: Any,
) -> tuple[CompletionResult, str]:
    """La primera llamada del turno con un modelo propio (ADR-044 D4) y el modelo que sigue.

    Si falla, degrada, rechaza o termina vacía (sin texto ni tools), y no se mostró texto,
    se pide una sola vez a ``backup_model`` con lo que queda del presupuesto. Queda un warning con
    la clave y el tipo de error: una clave mal configurada no puede pasar inadvertida. Un
    rechazo no se loguea: depende de lo que escribió la persona (regla #4a).
    """
    started = time.monotonic()
    error: LlmError | None = None
    result: CompletionResult | None = None
    reason = "vacía"
    try:
        result = await _call_model(
            llm_client, events, model=model, backup_model=backup_model, **request
        )
    except ModelNotServedError:
        raise
    except LlmError as exc:
        error = exc
        reason = type(exc).__name__
    if result is not None and result.finish_reason in {"degraded", _REFUSAL_REASON}:
        reason = result.finish_reason
    elif result is not None and (result.text.strip() or result.tool_calls):
        return result, model
    remaining_s = PROVIDER_TOTAL_BUDGET_S - (time.monotonic() - started)
    if remaining_s > 0 and (events is None or events.restart_text()):
        if reason != _REFUSAL_REASON:
            logger.warning("tool_loop: falló el modelo de %s, sigue el base (%s)", model, reason)
        backup = await _call_model(
            llm_client, events, model=backup_model, budget_s=remaining_s, **request
        )
        return backup, backup_model
    if result is None:
        assert error is not None
        raise error
    return result, model


async def _run_call(
    call: ToolCall,
    registries: tuple[ToolRegistry, ToolRegistry | None],
    events: TurnEvents | None,
) -> dict[str, object]:
    """Ejecuta una tool call; con ``events``, avisa el ``step`` al arrancar y al terminar.

    El ``step`` sale solo para una tool del registry (regla #4a): el nombre de una que
    el modelo invento no es un identificador fijo y no viaja al cliente.
    """
    known = any(r is not None and r.has(call.name) for r in registries)
    notify = events if known else None
    if notify is not None:
        await notify.step(call.name, "running")
    result = await _execute_anywhere(call.name, call.arguments, registries)
    if notify is not None:
        await notify.step(call.name, _step_status(result))
    return result


def _step_status(result: dict[str, object]) -> StepStatus:
    """Cómo terminó una tool. ``no_effect``: no falló, pero no cambió nada."""
    if isinstance(result.get("error"), dict):
        return "error"
    unchanged = result.get("created") is False or result.get("changed") is False
    return "no_effect" if unchanged or _is_stop(result) else "done"


def _fits(result: dict[str, object]) -> bool:
    """``True`` si el JSON de ``result`` entra en ``TOOL_RESULT_MAX_BYTES``."""
    return len(json.dumps(result, ensure_ascii=False).encode("utf-8")) <= TOOL_RESULT_MAX_BYTES


def _trim_lists(result: dict[str, object]) -> dict[str, object] | None:
    """El resultado con sus listas recortadas hasta entrar en el tope, o ``None``.

    Recorta las listas del primer nivel, de la más pesada (en bytes) a la más liviana: de
    la primera que, recortada sola, hace entrar el resultado, deja los primeros elementos
    que entran. Solo si ninguna alcanza sola se vacía la más pesada y se vuelve a probar
    con las demás. ``truncated`` dice, de cada lista recortada, cuántos elementos mostró y
    cuántos omitió, para que el modelo sepa que no vio todo (ADR-039 D4); una lista que
    entra entera no figura. Los demás campos quedan igual. ``None`` si no hay listas o si
    ni vaciándolas todas entra: ninguna queda vaciada sin que sirva.
    """
    pending = [k for k, v in result.items() if isinstance(v, list) and v]
    pending.sort(
        key=lambda k: len(json.dumps(result[k], ensure_ascii=False).encode()), reverse=True
    )
    base = dict(result)
    truncated: dict[str, dict[str, int]] = {}
    while pending:
        for key in pending:
            rows = _rows_that_fit(base, truncated, key)
            if rows is not None:
                return _with_rows(base, truncated, key, rows)
        emptied = pending.pop(0)
        truncated[emptied] = {"shown": 0, "omitted": len(base[emptied])}  # type: ignore[arg-type]
        base[emptied] = []
    return None


def _with_rows(
    base: dict[str, object], truncated: dict[str, dict[str, int]], key: str, rows: int
) -> dict[str, object]:
    """``base`` con los primeros ``rows`` elementos de ``key``, y ``truncated`` si faltan."""
    items: list[object] = base[key]  # type: ignore[assignment]
    marks = dict(truncated)
    if rows < len(items):
        marks[key] = {"shown": rows, "omitted": len(items) - rows}
    trimmed = {**base, key: items[:rows]}
    if marks:
        trimmed["truncated"] = marks
    return trimmed


def _rows_that_fit(
    base: dict[str, object], truncated: dict[str, dict[str, int]], key: str
) -> int | None:
    """La mayor cantidad de elementos de ``key`` (de 0 a todos) con la que entra, o ``None``.

    Búsqueda binaria: cuantos más elementos, más pesa el resultado.
    """
    items: list[object] = base[key]  # type: ignore[assignment]
    low, high, best = 0, len(items), None
    while low <= high:
        middle = (low + high) // 2
        if _fits(_with_rows(base, truncated, key, middle)):
            best, low = middle, middle + 1
        else:
            high = middle - 1
    return best


def _tool_message(call: ToolCall, result: dict[str, object]) -> ChatMessage:
    """El ``ChatMessage(role='tool')`` que se inyecta al historial para ``call``.

    Aplica el tope de bytes: un resultado demasiado grande recorta sus listas
    (``_trim_lists``) y, si no alcanza, se reemplaza por un ``tool_error`` (ADR-039 D4).
    Marca ``is_error`` si lo que se inyecta tiene la forma de ``tool_error`` (ADR-031 D5):
    el cliente de Anthropic lo manda como un ``tool_result`` con ``is_error``.
    """
    injected = result
    if not _fits(injected):
        injected = _trim_lists(result) or tool_error(
            "result_too_large", f"resultado de {call.name} demasiado grande"
        )
    content = json.dumps(injected, ensure_ascii=False)
    return ChatMessage(
        role="tool",
        tool_call_id=call.id,
        name=call.name,
        content=content,
        # La forma de ``tool_error``: ``{"error": {...}}``. Un resultado exitoso que trae
        # una clave ``error`` en ``None`` no cuenta.
        is_error=isinstance(injected.get("error"), dict),
    )


async def run_tool_loop(
    *,
    llm_client: object,
    model: str,
    messages: list[ChatMessage],
    specs: list[ToolSpec],
    registries: tuple[ToolRegistry, ToolRegistry | None],
    max_iterations: int = MAX_TOOL_ITERATIONS,
    thinking: bool | None = None,
    fallback_text: str,
    events: TurnEvents | None = None,
    backup_model: str | None = None,
    confirm: Callable[[Sequence[Mapping[str, object]]], str | None] | None = None,
) -> ToolLoopResult:
    """Loop principal de inferencia + ejecucion de tools.

    Por cada iteracion:
    1. Llama a ``llm_client.complete(model=model, messages=messages,
       tools=specs or None)``.
    2. Termina si no hay tool_calls O si finish_reason es terminal
       (``stop`` / ``length`` / ``degraded`` / ``content_filter``). Un rechazo
       (``content_filter``) descarta el texto y el razonamiento de esa llamada.
    3. Si hay tool_calls: agrega un ChatMessage(role='assistant') al historial
       con ``tool_calls`` preservado, ejecuta cada tool via
       ``_execute_anywhere``, acumula en ``actions`` y agrega un
       ChatMessage(role='tool') por cada resultado.
    4. Al agotar ``max_iterations`` sin converger, el ultimo ``result.text`` vino antes
       de sus tools (se retira y no se guarda, ADR-040): fuerza UNA completion final con las mismas
       tools y ``tool_choice="none"`` (no puede llamarlas) para que el modelo
       responda en lenguaje natural (en vez de seguir tool-calleando) y
       el usuario vea una respuesta real, no el ``fallback_text`` generico. Si esa
       completion forzada tambien vuelve vacia: ``_ACTIONS_DONE_TEXT`` (ack) cuando hubo una
       tool EXITOSA y el turno corto limpio, y recien sin eso, ``fallback_text``.
       finish_reason reportado sera ``'max_iterations'`` (parada forzada por el guard;
       un sentinel honesto para telemetria, no se confunde con un ``'stop'`` real).

    Args:
        llm_client: Implementacion de ``LLMClient`` (real o fake).
        model: Modelo que se le pide a ``llm_client.complete``: el del modo, que
            resuelve el caller desde la config (decision #5).
        messages: Historial inicial (system + user actual). Se muta con los
            turnos del tool loop; el caller puede pasar una copia si necesita
            preservar el original.
        specs: ``ToolSpec`` a pasar al modelo; ``None`` si la lista esta vacia
            (el alias conversacional no ve tools).
        registries: Tupla ``(default_registry, memory_registry|None)`` de
            ``MemoryContext.registries``.
        max_iterations: Guard maximo de iteraciones (default ``MAX_TOOL_ITERATIONS``).
        thinking: Intencion de razonamiento (ADR-028 D3): ``True`` razonar, ``False``
            no razonar, ``None`` sin preferencia. Passthrough puro hacia
            ``llm_client.complete``, que la traduce a ``reasoning_effort`` solo si el
            proveedor lo soporta; lo decide el router por rol.
        fallback_text: Texto de fallback si el texto final esta vacio.
        events: Canal de eventos del turno en vivo (``/v1/chat/stream``). Con el, cada
            llamada va por ``stream`` y emite el texto y el razonamiento a medida que
            llegan; el texto de una vuelta que pide tools se retira (``discard``) antes
            de ejecutarlas, y cada tool emite su ``step``; el acuse o el fallback del
            final salen como un tramo mas. ``None`` (default): ``complete``, sin eventos.
        backup_model: El alias base, si ``model`` es el propio del modo (ADR-044 D4):
            contesta si la primera llamada falla sin haber mostrado texto, y sigue hasta el
            final del turno. Despues de una tool no se cambia de modelo.
        confirm: Con las acciones del turno, el texto que lo cierra sin otra llamada al
            modelo (``app.llm.confirmations``), o ``None`` si contesta el modelo.

    Returns:
        Un ``ToolLoopResult`` (inmutable) con ``text``, ``actions``, ``finish_reason``
        y ``reasoning`` (ver el docstring del dataclass). El ``reasoning`` acumula el
        canal de razonamiento separado de cada iteracion del loop (concatenado), igual
        que ``actions`` acumula las tools ejecutadas; ``None`` si ninguna iteracion
        expuso razonamiento.
    """
    actions: list[dict[str, object]] = []
    tool_specs: list[ToolSpec] | None = specs if specs else None

    last_text: str = ""
    last_finish_reason: str = "stop"
    # Razonamiento acumulado de TODAS las iteraciones (patron ``reasoning_parts`` del
    # playground): cada ``CompletionResult`` trae el canal de razonamiento SEPARADO del
    # ``content``; se concatena al final. Hoy el router lo descartaba; ahora se devuelve
    # para que el endpoint pueda re-trocearlo como evento SSE ``reasoning``.
    reasoning_parts: list[str] = []
    remaining_calls = MAX_TOOL_CALLS_PER_TURN
    remaining_runs = MAX_TOOL_RUNS_PER_TURN

    for _ in range(max_iterations):
        if backup_model is not None:
            result, model = await _call_with_backup(
                llm_client,
                events,
                model=model,
                backup_model=backup_model,
                messages=messages,
                tools=tool_specs,
                thinking=thinking,
            )
            backup_model = None
        else:
            result = await _call_model(
                llm_client,
                events,
                model=model,
                messages=messages,
                tools=tool_specs,
                thinking=thinking,
            )
        last_finish_reason = result.finish_reason
        if result.finish_reason == _REFUSAL_REASON:
            # Rechazo: ni el texto parcial ni el razonamiento de esta llamada se usan.
            # En streaming el parcial ya se mostro (no se puede retirar), pero no entra
            # en el texto final que se guarda.
            last_text = ""
            break
        last_text = result.text
        if result.reasoning:
            reasoning_parts.append(result.reasoning)

        # Sin tool_calls o finish_reason terminal -> terminar
        if not result.tool_calls or result.finish_reason in _TERMINAL_REASONS:
            break

        # Tope del turno: se ejecutan a lo sumo las llamadas que quedan de
        # MAX_TOOL_CALLS_PER_TURN (ADR-039 D3), sin contar los frenos. El assistant message
        # lleva TODAS las calls y la respuesta cruda del proveedor sin tocar (ADR-031 D5: el
        # historial de la vuelta es solo agregado); las que pasan el tope no se ejecutan, no
        # entran en ``actions`` y reciben un ``tool_error``.
        # El texto de esta vuelta precede a las tools: no es la respuesta (#677). Ya se
        # mostro en vivo; se retira antes del primer ``step``. Va igual en el historial.
        if events is not None:
            await events.discard_text()

        messages.append(
            ChatMessage(
                role="assistant",
                content=result.text or None,
                tool_calls=list(result.tool_calls),
                provider_blocks=result.provider_blocks,
            )
        )

        # Ejecutar cada tool call y acumular en actions + historial.
        for registry in registries:
            if registry is not None:
                registry.start_round()
        tool_call: ToolCall
        for tool_call in result.tool_calls:
            if remaining_calls == 0 or remaining_runs == 0:
                not_run = tool_error("call_limit", "no se ejecutó: tope de llamadas por turno")
                messages.append(_tool_message(tool_call, not_run))
                continue
            tool_result = await _run_call(tool_call, registries, events)
            remaining_runs -= 1
            if not _is_stop(tool_result):
                remaining_calls -= 1
            actions.append(
                {
                    "id": tool_call.id,
                    "name": tool_call.name,
                    "arguments": tool_call.arguments,
                    "result": tool_result,
                }
            )
            # Cap de bytes ANTES de inyectar al historial del LLM (defensa en profundidad):
            # un resultado anormalmente grande NO inunda el context window.
            messages.append(_tool_message(tool_call, tool_result))

        if confirm is not None and (confirmed := confirm(actions)) is not None:
            if events is not None:
                await events.text_block(confirmed)
            return ToolLoopResult(
                text=confirmed,
                actions=actions,
                finish_reason="stop",
                reasoning="".join(reasoning_parts) or None,
            )

        if remaining_calls == 0 or remaining_runs == 0:
            # Tope agotado: UNA respuesta final con ``tool_choice="none"``. Pasar de ``auto``
            # a ``none`` invalida la cache de los mensajes, asi que esta llamada reusa solo
            # tools y system; se mandan las mismas tools para no perder tambien esa parte,
            # con la intencion de razonamiento del turno. Sin texto, el acuse de exito no
            # corresponde (el modelo queria seguir): si alguna tool salio bien, una linea
            # neutra que manda a las filas de acciones; si no, el respaldo.
            final = await _call_model(
                llm_client,
                events,
                model=model,
                messages=messages,
                tools=tool_specs,
                thinking=thinking,
                tool_choice="none",
            )
            if final.finish_reason == _REFUSAL_REASON:
                last_text = ""
                last_finish_reason = _REFUSAL_REASON
            else:
                last_text = final.text
                if final.reasoning:
                    reasoning_parts.append(final.reasoning)
                last_finish_reason = final.finish_reason if final.text else _TOOL_CALL_LIMIT_REASON
            break
    else:
        # Guard agotado sin converger: el modelo nunca produjo una respuesta final en
        # lenguaje natural (tipicamente loopeo llamando tools, p.ej. el modelo reintentando
        # un stub). Se marca el sentinel 'max_iterations' (honesto, no un 'stop' real). El
        # rescate del texto vacio se hace abajo, COMPARTIDO con el corte temprano. El texto
        # de la ultima vuelta vino antes de sus tools: ya se retiro y no se guarda (ADR-040),
        # asi que responde la completion forzada.
        last_finish_reason = "max_iterations"
        last_text = ""

    # Rescate de respuesta vacia tras accionar tools (gotcha MEDIDO en E2E con el modelo
    # local de antes de ADR-028; puede pasar con cualquier modelo): el modelo puede cortar
    # con finish_reason terminal ('stop') y content VACIO DESPUES de ejecutar una tool
    # (p.ej. agendar) — o agotar el guard. En ambos casos hay acciones
    # ejecutadas pero NO una confirmacion en lenguaje natural, y el usuario veria el
    # fallback generico (lee como error aunque la accion SI ocurrio). Forzamos UNA
    # completion final sin poder llamar tools (un unico shot -> no loopea) para
    # que el modelo confirme lo accionado. Si la forzada vuelve con texto, su
    # finish_reason real reemplaza al terminal-vacio / al sentinel 'max_iterations'
    # (telemetria honesta); si vuelve vacia, cae al fallback de abajo (no empeora el caso
    # previo). Cualquier LlmError de esta llamada propaga al caller (route), que degrada.
    # Se gatea en ``actions`` (no en ``not last_text`` a secas) para no forzar una segunda
    # vuelta ante una respuesta conversacional normal que legitimamente vino vacia.
    # Tras un rechazo o con el tope de tools ya agotado (que ya hizo su llamada final) no se
    # fuerza otra.
    if not last_text and actions and last_finish_reason not in _NO_RESCUE_REASONS:
        # thinking=False a proposito: la confirmacion no necesita razonar, y un modelo que
        # razona puede volcar el texto al canal de reasoning y dejar el content VACIO. Es
        # intencion, no un switch: cada cliente la traduce a lo que entiende su proveedor;
        # si el modelo razona igual y su texto queda solo en el reasoning, el turno cae al
        # ack o al fallback de abajo. Las tools van IGUALES pero con ``tool_choice="none"``
        # (ADR-031 D5): sacarlas cambiaria el prefijo que el proveedor controla.
        forced = await _call_model(
            llm_client,
            events,
            model=model,
            messages=messages,
            tools=tool_specs,
            thinking=False,
            tool_choice="none",
        )
        if forced.finish_reason == _REFUSAL_REASON:
            last_finish_reason = _REFUSAL_REASON
        else:
            last_text = forced.text
            if forced.reasoning:
                reasoning_parts.append(forced.reasoning)
            if last_text:
                last_finish_reason = forced.finish_reason

    # Texto final: el del modelo si vino. Si no: ack determinista cuando hubo una tool
    # EXITOSA y el turno corto LIMPIO (no se agoto el guard) — no mostrar el fallback-error
    # tras una accion exitosa que solo quedo sin confirmacion en lenguaje natural. Se
    # EXCLUYEN las acciones con error (``{"error": ...}``, ver tool_error): tras un fallo de
    # tool el ack mentiria exito, ahi se usa el fallback. Con el tope de tools agotado y
    # alguna exitosa, la linea neutra que manda a las filas de acciones. En max_iterations
    # (loop trabado) o sin acciones exitosas, el ``fallback_text`` honesto.
    # Una tool que quedó esperando confirmación tampoco es una acción hecha (``_acknowledged``),
    # y si quedó sin resolver no se dice «Listo» aunque otra haya salido bien.
    acknowledged = _acknowledged(actions)
    if last_text:
        final_text = last_text
    elif acknowledged and last_finish_reason != "max_iterations" and _left_undone(actions):
        final_text = _PARTLY_DONE_TEXT
    elif acknowledged and last_finish_reason not in _NO_ACK_REASONS:
        final_text = _ACTIONS_DONE_TEXT
    elif acknowledged and last_finish_reason == _TOOL_CALL_LIMIT_REASON:
        final_text = _CAP_REACHED_TEXT
    else:
        final_text = fallback_text
    if events is not None and not last_text:
        # Streaming: el acuse o el fallback todavia no se mostraron; salen como un tramo
        # mas. El texto final es lo que la persona ve (salvo un parcial rechazado, que se
        # mostro y no se guarda).
        await events.text_block(final_text)
    reasoning = "".join(reasoning_parts) or None
    return ToolLoopResult(
        text=final_text,
        actions=actions,
        finish_reason=last_finish_reason,
        reasoning=reasoning,
    )
