"""Cliente LLM falso y programable para tests (M2).

``FakeLlmClient`` implementa ``LLMClient`` sin red: se le programan las
respuestas (o errores) que debe devolver. Vive en ``app/`` (no en
``tests/``) para reusarlo en los tests del router y del pool de milestones
futuros (M3+).

Uso tipico::

    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(CompletionResult(...))
    result = await fake.complete(model="agente", messages=[...])

Si se programa una excepcion, ``complete`` la levanta. Por default
``health`` reporta sano; se puede forzar con ``set_health``.

``stream`` usa los chunks de ``queue_chunks``; sin chunks programados, re-emite el
proximo resultado de ``queue_result`` como chunks (``result_chunks``), asi un test del
chat con streaming real programa el turno igual que uno sin streaming.
"""

from __future__ import annotations

import json
from collections import deque
from collections.abc import AsyncIterator

from app.llm.errors import degraded_response
from app.llm.schemas import (
    ChatMessage,
    CompletionChunk,
    CompletionResult,
    ModelHealth,
    TokenUsage,
    ToolChoice,
    ToolSpec,
)

# Texto neutro cuando el fake de la app (sin proveedor configurado) atiende un turno
# sin respuestas programadas (degrade_when_empty=True).
_FAKE_DEGRADED_TEXT = "La IA está pausada en este entorno (sin proveedor configurado)."

# Code-points por chunk de texto al re-emitir un resultado como stream.
_RESULT_CHUNK_SIZE = 6


def result_chunks(result: CompletionResult) -> list[CompletionChunk]:
    """Un ``CompletionResult`` como los chunks de un stream que lo produciría.

    El razonamiento primero (un chunk), el texto en ventanas de ``_RESULT_CHUNK_SIZE``
    code-points, cada tool call entera como un fragmento de Chat Completions y un chunk
    final con el ``finish_reason``, el uso (si el resultado lo informa) y los bloques
    crudos. ``stream_completion`` lo vuelve a juntar en un resultado equivalente.
    """
    chunks: list[CompletionChunk] = []
    if result.reasoning:
        chunks.append(CompletionChunk(delta_text="", reasoning_delta=result.reasoning))
    text = result.text
    chunks.extend(
        CompletionChunk(delta_text=text[i : i + _RESULT_CHUNK_SIZE])
        for i in range(0, len(text), _RESULT_CHUNK_SIZE)
    )
    for index, call in enumerate(result.tool_calls):
        fragment = {
            "index": index,
            "id": call.id,
            "type": "function",
            "function": {"name": call.name, "arguments": json.dumps(call.arguments)},
        }
        delta = {"choices": [{"index": 0, "delta": {"tool_calls": [fragment]}}]}
        chunks.append(CompletionChunk(delta_text="", tool_call_delta=delta))
    usage = (
        TokenUsage(
            prompt_tokens=result.prompt_tokens,
            completion_tokens=result.completion_tokens,
            model_name=result.model_name,
            cache_read_tokens=result.cache_read_tokens,
            cache_creation_tokens=result.cache_creation_tokens,
        )
        if result.usage_reported
        else None
    )
    chunks.append(
        CompletionChunk(
            delta_text="",
            finish_reason=result.finish_reason,
            usage=usage,
            provider_blocks=result.provider_blocks,
        )
    )
    return chunks


class FakeLlmClient:
    """Implementa ``LLMClient`` con respuestas programables."""

    def __init__(
        self,
        *,
        models: frozenset[str],
        record_calls: bool = True,
        degrade_when_empty: bool = False,
    ) -> None:
        """``models``: los modelos que el fake dice servir (``serves_model``).

        - ``record_calls``: ``True`` (default para tests) guarda cada llamada en
          ``complete_calls`` y ``stream_calls``. ``False`` (singleton de la app) no
          acumula mensajes ni memoria descifrada en RAM.
        - ``degrade_when_empty``: ``False`` (default para tests) levanta
          ``AssertionError`` si no hay respuestas programadas. ``True`` (servidor de dev
          con ``LLM_BACKEND=fake``) devuelve una respuesta degradada (``finish_reason=
          "degraded"``) en vez de 500.
        """
        self._models = models
        self._record_calls = record_calls
        self._degrade_when_empty = degrade_when_empty
        self._results: deque[CompletionResult | BaseException] = deque()
        self._chunks: deque[list[CompletionChunk | BaseException] | BaseException] = deque()
        self._healthy = True
        self.complete_calls: list[dict[str, object]] = []
        self.stream_calls: list[dict[str, object]] = []

    # ---------- programacion ----------

    def queue_result(self, result: CompletionResult) -> None:
        """Encola un resultado para la proxima llamada a ``complete``.

        ``complete`` devuelve el ``CompletionResult`` encolado TAL CUAL, incluido su
        canal ``reasoning`` (separado del ``content``): encolar un resultado con
        ``reasoning`` alcanza para ejercitar el evento SSE ``reasoning`` del chat con
        ``LLM_BACKEND=fake`` (sin proveedor). No hace falta una API aparte.
        """
        self._results.append(result)

    def queue_error(self, error: BaseException) -> None:
        """Encola un error para la proxima llamada a ``complete``."""
        self._results.append(error)

    def queue_chunks(self, chunks: list[CompletionChunk | BaseException]) -> None:
        """Encola una secuencia de chunks para la proxima llamada a ``stream``.

        Un error dentro de la lista se levanta en ese punto: un corte a mitad del stream.
        """
        self._chunks.append(chunks)

    def queue_stream_error(self, error: BaseException) -> None:
        """Encola un error para la proxima llamada a ``stream``."""
        self._chunks.append(error)

    def set_health(self, healthy: bool) -> None:
        self._healthy = healthy

    # ---------- contrato LLMClient ----------

    def serves_model(self, model: str) -> bool:
        return model in self._models

    async def complete(
        self,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None = None,
        max_tokens: int = 1024,
        temperature: float = 0.7,
        thinking: bool | None = None,
        tool_choice: ToolChoice = "auto",
        timeout_s: float | None = None,
        budget_s: float | None = None,
        backup_model: str | None = None,
    ) -> CompletionResult:
        # ``thinking`` se registra para que los tests de routing por rol (ADR-012
        # D4) puedan afirmar que el router lo deriva correcto (False conversacional,
        # True agente, None desconocido).
        if self._record_calls:
            self.complete_calls.append(
                {
                    "model": model,
                    "messages": messages,
                    "tools": tools,
                    "thinking": thinking,
                    "tool_choice": tool_choice,
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                }
            )
        if not self._results:
            if self._degrade_when_empty:
                return degraded_response(text=_FAKE_DEGRADED_TEXT, model_name=model)
            raise AssertionError("FakeLlmClient: no hay resultados programados")
        item = self._results.popleft()
        if isinstance(item, BaseException):
            raise item
        return item

    async def stream(
        self,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None = None,
        max_tokens: int = 1024,
        temperature: float = 0.7,
        thinking: bool | None = None,
        tool_choice: ToolChoice = "auto",
        timeout_s: float | None = None,
        backup_model: str | None = None,
    ) -> AsyncIterator[CompletionChunk]:
        if self._record_calls:
            self.stream_calls.append(
                {
                    "model": model,
                    "messages": messages,
                    "tools": tools,
                    "thinking": thinking,
                    "tool_choice": tool_choice,
                }
            )
        for chunk in self._next_chunks(model):
            if isinstance(chunk, BaseException):
                raise chunk
            yield chunk

    def _next_chunks(self, model: str) -> list[CompletionChunk | BaseException]:
        """Los chunks programados, o el próximo resultado de ``complete`` como chunks.

        Sin nada programado: con ``degrade_when_empty``, la respuesta degradada como un
        stream; si no, ``AssertionError``. Un error programado se levanta antes del
        primer chunk.
        """
        item: list[CompletionChunk | BaseException] | CompletionResult | BaseException
        if self._chunks:
            item = self._chunks.popleft()
        elif self._results:
            item = self._results.popleft()
        elif self._degrade_when_empty:
            item = degraded_response(text=_FAKE_DEGRADED_TEXT, model_name=model)
        else:
            raise AssertionError("FakeLlmClient: no hay chunks programados")
        if isinstance(item, BaseException):
            raise item
        if isinstance(item, CompletionResult):
            return list(result_chunks(item))
        return item

    async def health(self) -> ModelHealth:
        model_name = next(iter(self._models), "")
        return ModelHealth(model_name=model_name, healthy=self._healthy)

    async def aclose(self) -> None:
        """No-op: el Fake no tiene recursos de red que liberar.

        Existe para que el teardown del lifespan/pool cierre el cliente LLM de
        forma uniforme sea Fake o real (``ResilientClient``/``OpenAICompatClient``).
        """
        return None
