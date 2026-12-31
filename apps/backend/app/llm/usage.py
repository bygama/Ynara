"""Uso de tokens de las llamadas al modelo de un turno (tope diario por usuario).

``MeteredClient`` envuelve el ``LLMClient`` del turno (el ``ResilientClient`` o un
fake) y anota en un ``UsageTally`` lo que informa el proveedor en cada llamada, sin
tocar el router ni el tool loop: un turno puede hacer varias llamadas (las vueltas
del tool loop y la confirmación forzada) y, si una vuelta tardía falla, ``route()``
degrada pero las anteriores ya quedaron anotadas.

Qué se anota:

- ``complete``: los tokens del ``CompletionResult``. Una respuesta degradada no se
  anota (ningún proveedor respondió). Una que no trajo ``usage``
  (``usage_reported=False``) cuenta como llamada con uso desconocido, no como gratis.
- ``stream``: el ``usage`` del chunk que lo trae. Un stream que emitió algo y terminó
  (bien o cortado) sin ``usage`` cuenta como desconocido; uno que falló antes del
  primer chunk no se anota (el proveedor no respondió).

Las claves son el modelo concreto que respondió (``model_name``): un respaldo puede
cambiar de modelo a mitad del turno. Un stream sin ``usage`` no lo dice: se anota con el
alias base del modo (``base_alias``) y no con la clave pedida, que en un modo con modelo
propio diría si el turno era de salud (ADR-044 D6).

De la entrada se anota además lo que se leyó y se escribió en la caché (ya incluido en
``prompt_tokens``), para estimar el costo con el precio de cada clase
(``app/llm/pricing.py``).

``history_sent`` es cuántos mensajes del historial (``user`` / ``assistant`` antes del
pedido actual) llevó la primera llamada del tally: con el historial cargado, da cuántos
recortó el router por presupuesto. Nunca se anota texto (regla #4).
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

from app.llm.clients.base import LLMClient
from app.llm.schemas import (
    ChatMessage,
    CompletionChunk,
    CompletionResult,
    ModelHealth,
    TokenUsage,
    ToolChoice,
    ToolSpec,
)

_DEGRADED = "degraded"


@dataclass
class ModelUsage:
    """Uso acumulado de un modelo: tokens informados y llamadas (con y sin uso)."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    calls: int = 0
    unknown_calls: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0

    @property
    def total_tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens


class UsageTally:
    """Acumula el uso de las llamadas de un turno, por modelo."""

    def __init__(self, *, min_completion_tokens: int = 0) -> None:
        """``min_completion_tokens``: lo mínimo que se anota de salida por llamada.

        Para una llamada cuyo largo de salida diría qué contestó (el clasificador, ADR-044
        D6). Si la salida real es más larga (razonó), se anota la real.
        """
        self._by_model: dict[str, ModelUsage] = {}
        self._min_completion_tokens = min_completion_tokens
        self.history_sent: int | None = None

    def note_request(self, messages: list[ChatMessage]) -> None:
        """Anota cuántos mensajes de historial llevó la primera llamada (las demás no)."""
        if self.history_sent is None:
            turns = sum(1 for message in messages if message.role in {"user", "assistant"})
            self.history_sent = max(turns - 1, 0)

    def add_result(self, result: CompletionResult) -> None:
        """Anota una completion; ignora la degradada (no respondió ningún proveedor)."""
        if result.finish_reason == _DEGRADED:
            return
        entry = self._entry(result.model_name)
        entry.calls += 1
        if result.usage_reported:
            entry.prompt_tokens += result.prompt_tokens
            entry.completion_tokens += max(result.completion_tokens, self._min_completion_tokens)
            entry.cache_read_tokens += result.cache_read_tokens
            entry.cache_write_tokens += result.cache_creation_tokens
        else:
            entry.unknown_calls += 1

    def add_stream(self, usage: TokenUsage | None, *, model: str) -> None:
        """Anota un stream: con su ``usage`` o, sin él, como llamada desconocida."""
        if usage is None:
            entry = self._entry(model)
            entry.calls += 1
            entry.unknown_calls += 1
            return
        entry = self._entry(usage.model_name)
        entry.calls += 1
        entry.prompt_tokens += usage.prompt_tokens
        entry.completion_tokens += usage.completion_tokens
        entry.cache_read_tokens += usage.cache_read_tokens
        entry.cache_write_tokens += usage.cache_creation_tokens

    def merge(self, other: UsageTally) -> None:
        """Suma el uso de ``other`` a este tally (la traza junta el clasificador)."""
        for model, usage in other.by_model().items():
            entry = self._entry(model)
            for field, value in vars(usage).items():
                setattr(entry, field, getattr(entry, field) + value)

    def by_model(self) -> dict[str, ModelUsage]:
        """Copia del uso por modelo (vacía si no hubo llamadas que anotar)."""
        return {model: ModelUsage(**vars(entry)) for model, entry in self._by_model.items()}

    def _entry(self, model: str) -> ModelUsage:
        return self._by_model.setdefault(model, ModelUsage())


class MeteredClient:
    """``LLMClient`` que delega en otro y anota el uso de cada llamada en un tally."""

    def __init__(
        self, inner: LLMClient, tally: UsageTally, *, base_alias: str | None = None
    ) -> None:
        """``base_alias``: el alias base del modo del turno; ``None`` = el modelo pedido."""
        self._inner = inner
        self._tally = tally
        self._base_alias = base_alias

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
        self._tally.note_request(messages)
        # Solo si vienen: un cliente de proveedor no los recibe.
        extra: dict[str, Any] = {} if budget_s is None else {"budget_s": budget_s}
        if backup_model is not None:
            extra["backup_model"] = backup_model
        result = await self._inner.complete(
            model=model,
            messages=messages,
            tools=tools,
            max_tokens=max_tokens,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
            timeout_s=timeout_s,
            **extra,
        )
        self._tally.add_result(result)
        return result

    def stream(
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
        self._tally.note_request(messages)
        extra = {} if backup_model is None else {"backup_model": backup_model}
        return self._stream(
            self._inner.stream(
                model=model,
                messages=messages,
                tools=tools,
                max_tokens=max_tokens,
                temperature=temperature,
                thinking=thinking,
                tool_choice=tool_choice,
                timeout_s=timeout_s,
                **extra,
            ),
            model=model,
        )

    async def _stream(
        self, chunks: AsyncIterator[CompletionChunk], *, model: str
    ) -> AsyncIterator[CompletionChunk]:
        usage: TokenUsage | None = None
        emitted = False
        try:
            async for chunk in chunks:
                emitted = True
                if chunk.usage is not None:
                    usage = chunk.usage
                yield chunk
        finally:
            # También si el stream se corta o el consumidor lo abandona: lo que ya
            # respondió el proveedor se cobró.
            if emitted:
                self._tally.add_stream(usage, model=self._base_alias or model)

    async def health(self) -> ModelHealth:
        return await self._inner.health()

    def serves_model(self, model: str) -> bool:
        return self._inner.serves_model(model)
