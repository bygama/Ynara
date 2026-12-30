"""Eventos en vivo de un turno del chat (streaming real de ``POST /v1/chat/stream``).

``TurnEvents`` es el canal por el que el tool loop y el router avisan, mientras el turno
corre, lo que el cliente puede mostrar: el texto a medida que el modelo lo escribe
(``token``), el razonamiento (``reasoning``), cada tool que arranca y termina
(``step``) y el aviso de que el texto mostrado hasta ahí no es la respuesta (``discard``,
#677). No sabe de HTTP ni de SSE: recibe una función ``emit(nombre, payload)`` y
el endpoint decide cómo serializarla.

Sin ``TurnEvents`` (``/v1/chat`` y los callers de siempre), el turno corre igual que
antes, con ``complete`` y sin eventos.

Regla #4a: un ``step`` lleva solo el nombre de la tool (un identificador fijo del
registry, como ``calendar.create_event``) y su estado; nunca sus argumentos ni su
resultado, que pueden traer contenido del usuario.

El texto que el modelo escribe antes de llamar una tool no es la respuesta y no se guarda
(ADR-040): sale en vivo, porque no se sabe que viene una tool hasta que el modelo la pide,
y el tool loop lo retira con ``discard`` antes de ejecutarla.

El texto pasa por ``ActionsLineFilter``: si el modelo imita la línea del registro de
acciones de su historial, esa línea no sale (ni a medias).
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any, Literal

from app.llm.actions_line import ActionsLineFilter
from app.llm.clients.parsers import OpenAIToolCallParser
from app.llm.errors import LlmTimeoutError
from app.llm.schemas import CompletionChunk, CompletionResult, ProviderBlocks, TokenUsage

# Espejo de ``StreamStepSchema`` (packages/shared-schemas). ``no_effect``: terminó sin cambiar
# nada (un alta frenada, algo que ya estaba así). Un cliente anterior lo descarta y deja el paso
# «sin confirmar», que no se cuenta.
StepStatus = Literal["running", "done", "no_effect", "error"]

# Separador entre dos tramos de texto del turno que quedan a la vista: el parcial de una
# llamada que el proveedor rechazó o cortó y el acuse o el fallback que sale después.
SEGMENT_SEPARATOR = "\n\n"

Emit = Callable[[str, dict[str, str]], Awaitable[None]]


def _elapsed_ms(since: float) -> int:
    return round((time.monotonic() - since) * 1000)


class TurnEvents:
    """Canal de eventos de un turno. Una instancia por turno, con estado."""

    def __init__(self, emit: Emit) -> None:
        self._emit = emit
        self._shown_text = False
        self._started = False
        self._filter = ActionsLineFilter()
        # Tiempos para la traza del turno (``app/services/turn_trace.py``): desde que se
        # crea el canal hasta el primer texto, y cuánto tardó cada tool, en orden.
        self._created = time.monotonic()
        self._tool_started: float | None = None
        self.first_token_ms: int | None = None
        self.tool_ms: list[int] = []

    @property
    def started(self) -> bool:
        """``True`` si ya salió algún evento en este turno (el stream arrancó)."""
        return self._started

    async def _send(self, name: str, payload: dict[str, str]) -> None:
        self._started = True
        await self._emit(name, payload)

    async def begin_text(self) -> None:
        """Abre un tramo de texto nuevo: si ya salió texto, manda el separador antes."""
        if self._shown_text:
            await self.token(SEGMENT_SEPARATOR)

    async def token(self, delta: str) -> None:
        """Un fragmento del texto de la respuesta (``delta`` vacío no se manda).

        Lo que puede ser el comienzo de la línea del registro queda retenido hasta
        saberlo; ``end_text`` larga lo retenido al cerrar el tramo.
        """
        await self._send_text(self._filter.feed(delta))

    async def end_text(self) -> None:
        """Cierra el tramo de texto: manda lo retenido que no era la línea del registro."""
        await self._send_text(self._filter.flush())

    async def _send_text(self, visible: str) -> None:
        if not visible:
            return
        self._shown_text = True
        if self.first_token_ms is None:
            self.first_token_ms = _elapsed_ms(self._created)
        await self._send("token", {"delta": visible})

    async def text_block(self, text: str) -> None:
        """Un tramo entero de una vez (el acuse, el fallback): separador y texto."""
        if not text:
            return
        await self.begin_text()
        await self.token(text)
        await self.end_text()

    async def discard_text(self) -> None:
        """Retira el texto que salió en este turno: era el previo a una tool (#677).

        Sin texto a la vista no manda nada. El tramo siguiente arranca sin separador.
        """
        if not self._shown_text:
            return
        self._shown_text = False
        await self._send("discard", {})

    def restart_text(self) -> bool:
        """``True`` si no hay texto a la vista: otro modelo puede contestar de cero.

        Olvida lo que quedó retenido de un comienzo cortado.
        """
        if self._shown_text:
            return False
        self._filter.flush()
        return True

    async def reasoning(self, delta: str) -> None:
        """Un fragmento del razonamiento del modelo (``delta`` vacío no se manda)."""
        if delta:
            await self._send("reasoning", {"delta": delta})

    async def step(self, tool: str, status: StepStatus) -> None:
        """Una tool que arranca (``running``) o termina (``done``, ``no_effect`` o ``error``)."""
        if status == "running":
            self._tool_started = time.monotonic()
        elif self._tool_started is not None:
            self.tool_ms.append(_elapsed_ms(self._tool_started))
            self._tool_started = None
        await self._send("step", {"tool": tool, "status": status})


async def _started_within(
    chunks: AsyncIterator[CompletionChunk], limit_s: float
) -> AsyncIterator[CompletionChunk]:
    """``chunks``, o ``LlmTimeoutError`` si el primero no llega en ``limit_s``."""
    try:
        async with asyncio.timeout(limit_s):
            first = await anext(chunks, None)
    except TimeoutError:
        raise LlmTimeoutError("presupuesto agotado") from None
    if first is not None:
        yield first
        async for chunk in chunks:
            yield chunk


async def stream_completion(
    llm_client: Any, events: TurnEvents, *, start_within_s: float | None = None, **request: Any
) -> CompletionResult:
    """Una llamada al modelo por ``stream``, emitiendo el texto y el razonamiento en vivo.

    Devuelve el mismo ``CompletionResult`` que habría dado ``complete`` con ese request:
    el texto y el razonamiento enteros, las tool calls juntadas de sus fragmentos
    (``OpenAIToolCallParser.accumulate``, que levanta ``ToolParsingError`` si llegan
    rotas), el ``finish_reason``, el uso y los bloques crudos del proveedor. Así el tool
    loop sigue igual después de la llamada.

    El primer fragmento de texto abre un tramo (``begin_text``). Un error del proveedor
    propaga tal cual: antes del primer chunk, el ``ResilientClient`` ya probó el
    respaldo; después, el turno degrada en ``route()``. Un stream que cierra sin
    ``finish_reason`` termina en ``stop`` (o ``tool_calls`` si trajo llamadas).
    ``start_within_s`` acota la espera del primer chunk, reintentos incluidos.
    """
    started = time.perf_counter()
    text_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_deltas: list[dict[str, Any]] = []
    finish_reason: str | None = None
    usage: TokenUsage | None = None
    blocks: ProviderBlocks | None = None
    chunks = llm_client.stream(**request)
    if start_within_s is not None:
        chunks = _started_within(chunks, start_within_s)
    async for chunk in chunks:
        if chunk.reasoning_delta:
            reasoning_parts.append(chunk.reasoning_delta)
            await events.reasoning(chunk.reasoning_delta)
        if chunk.delta_text:
            if not text_parts:
                await events.begin_text()
            text_parts.append(chunk.delta_text)
            await events.token(chunk.delta_text)
        if chunk.tool_call_delta is not None:
            tool_deltas.append(chunk.tool_call_delta)
        if chunk.finish_reason is not None:
            finish_reason = chunk.finish_reason
        if chunk.usage is not None:
            usage = chunk.usage
        if chunk.provider_blocks is not None:
            blocks = chunk.provider_blocks
    await events.end_text()
    tool_calls = OpenAIToolCallParser().accumulate(tool_deltas)
    if finish_reason is None:
        finish_reason = "tool_calls" if tool_calls else "stop"
    return CompletionResult(
        text="".join(text_parts),
        tool_calls=tool_calls,
        finish_reason=finish_reason,
        prompt_tokens=usage.prompt_tokens if usage is not None else 0,
        completion_tokens=usage.completion_tokens if usage is not None else 0,
        model_name=usage.model_name if usage is not None else str(request.get("model", "")),
        latency_ms=(time.perf_counter() - started) * 1000.0,
        reasoning="".join(reasoning_parts) or None,
        provider_blocks=blocks,
        usage_reported=usage is not None,
    )
