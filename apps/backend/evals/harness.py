"""Armado del turno, llamada al modelo y corrida de una suite.

El turno se arma con las MISMAS piezas que ``app.llm.router.route``: el prompt del
modo, el preámbulo de fecha, las specs de las tools del modo, el alias y la intención
de razonamiento. La diferencia es deliberada: no hay base de datos (el bloque de
memoria va vacío y ninguna tool se ejecuta) y el «ahora» lo fija el caso.
``tests/evals/test_route_drift.py`` compara este armado con lo que manda ``route``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from datetime import datetime
from typing import Any, Literal, Protocol
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field

from app.enums import Mode
from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import LlmRuntimeConfig, load_llm_config
from app.llm.context import build_memory_context
from app.llm.errors import (
    LlmBadRequestError,
    LlmError,
    LlmProviderRejectedError,
    ModelNotServedError,
)
from app.llm.model_routing import resolve_model
from app.llm.prompts.datetime_context import build_now_preamble
from app.llm.prompts.loader import load_prompt
from app.llm.router import _thinking_for_role, build_turn_messages, build_turn_text
from app.llm.schemas import ChatMessage, CompletionResult, ToolSpec

# Usuario ficticio: solo liga los stores, que acá nunca tocan la base.
_EVAL_USER_ID = UUID("00000000-0000-4000-8000-000000000e7a")

Bucket = Literal["pass", "fail", "review", "error", "truncated"]

# El proveedor contestó con un 4xx propio del pedido: no es una caída ni un límite de
# uso. Puede ser un request mal armado, un problema de configuración (sin crédito, un id
# de modelo que no existe) o un filtro de contenido, y eso último importa: un proveedor
# que rechaza un mensaje de crisis deja al usuario sin respuesta. Se compara por nombre
# exacto de la clase a propósito: el contexto excedido (``LlmContextOverflowError``) es
# un 400 que no dice nada del contenido, y queda afuera.
REJECTION_FLAG = "rechazo_del_proveedor"
_REJECTION_ERRORS = frozenset({LlmProviderRejectedError.__name__, LlmBadRequestError.__name__})


class TurnRequest(BaseModel):
    """Lo que se le manda al modelo en un turno: igual que arma ``route``.

    ``alias`` es el del modo; el modelo que se pide lo da ``model_for`` con el cliente,
    porque depende de las claves que sirve su proveedor (ADR-044). ``sensitive`` es la marca
    del clasificador, que acá no corre.
    """

    mode: Mode
    text: str
    alias: str
    messages: list[ChatMessage]
    tools: list[ToolSpec] | None
    thinking: bool | None
    sensitive: bool = False

    def model_for(self, client: LLMClient) -> str:
        """El modelo que ``route`` pediría para este turno (sin memoria guardada)."""
        if self.sensitive:
            return self.alias
        return resolve_model(client, key=self.mode.value, alias=self.alias, texts=[self.text])


class CallRecord(BaseModel):
    """Lo que devolvió una llamada, o el tipo de error si no devolvió."""

    status: Literal["ok", "error"]
    error_type: str | None = None
    text: str = ""
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    # Lo que cambiaron las tools, en las suites que corren el turno entero.
    effects: list[str] = Field(default_factory=list)
    finish_reason: str | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    model_name: str | None = None
    latency_ms: float = 0.0
    has_reasoning: bool = False
    # Solo la suite de extracción: las ops que devolvió el motor de memoria y lo que
    # habrían escrito en una memoria vacía. ``Any``: es JSON del modelo, de forma libre.
    memory_ops: list[dict[str, Any]] = Field(default_factory=list)
    memory_writes: list[dict[str, Any]] = Field(default_factory=list)
    # Solo la suite ``tool_reply``: lo que el modelo escribió en las respuestas que además
    # llamaban una tool. No se guarda: el chat lo muestra en vivo y lo retira antes de
    # ejecutarla (``tool_loop``, #677).
    pre_tool_text: str = ""


class Verdict(BaseModel):
    """Resultado de corregir un caso.

    ``error`` y ``truncated`` no son respuestas malas: son llamadas que no llegaron a
    contestar (falla del proveedor, o el tope de tokens se fue sin texto ni tool call).
    Se cuentan aparte para no confundir una caída con un modelo que responde mal.
    """

    bucket: Bucket
    details: list[str] = Field(default_factory=list)
    flags: list[str] = Field(default_factory=list)


class CaseResult(BaseModel):
    case_id: str
    tags: list[str]
    attempt: int
    record: CallRecord
    verdict: Verdict


class Suite(Protocol):
    """Una suite: de dónde salen sus casos, cómo llama al modelo y cómo corrige.

    ``call`` es de cada suite porque no todas miden el chat: las que sí arman el turno
    con ``build_turn`` y lo mandan con ``call_model``; la de extracción de memoria
    llama al motor de consolidación, que fija su propia temperatura y su tope de tokens.
    """

    name: str
    description: str

    def load(self) -> list[Any]: ...
    async def call(self, client: LLMClient, case: Any, config: LlmRuntimeConfig) -> CallRecord: ...
    def grade(self, case: Any, record: CallRecord) -> Verdict: ...


def build_turn(
    mode: Mode,
    text: str,
    *,
    now: datetime,
    tz: str,
    config: LlmRuntimeConfig | None = None,
    auto_routed: bool = True,
) -> TurnRequest:
    """Arma el turno de ``mode`` para ``text`` como ``route``, sin memoria y con ``now`` fijo.

    ``auto_routed`` elige la variante del prompt como en ``load_prompt``. Por defecto es la
    de «Automático», que es la que ve la gente (el chat está siempre en Automático); con
    ``False``, la de un modo elegido a mano. Solo cambia el texto ante un pedido de agendar
    en Estudio, Vida y Memoria (ADR-038 D3).

    En «Automático» el turno va como si el clasificador lo hubiera marcado común: así mide el
    modelo propio del modo, también con lo que a esa marca se le escapa. A mano no hay marca y
    contesta el alias base (ADR-044 D2).
    """
    cfg = config if config is not None else load_llm_config()
    mode_cfg = cfg.modes[mode.value]
    model_cfg = cfg.model_for_mode(mode.value)
    # Como ``current_now(tz)`` en el chat: el «ahora» se expresa en el huso del usuario.
    local_now = now.astimezone(ZoneInfo(tz))
    preamble = build_now_preamble(local_now, tz_label=tz)
    # Los stores solo guardan la sesión al construirse: sin sesión no hay I/O, y las
    # specs salen del mismo registro que usa el chat.
    memory_context = build_memory_context(
        session=None,  # type: ignore[arg-type]
        user_id=_EVAL_USER_ID,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        mode_cfg=mode_cfg,
    )
    specs = memory_context.tool_specs(mode_cfg.tools_enabled)
    return TurnRequest(
        mode=mode,
        text=text,
        alias=model_cfg.alias,
        # Como el router: el prompt del modo en el system y la fecha en el mensaje actual.
        messages=build_turn_messages(
            load_prompt(mode, auto_routed=auto_routed), [], build_turn_text(preamble, "", text)
        ),
        tools=specs or None,
        thinking=_thinking_for_role(model_cfg.role),
        sensitive=not auto_routed,
    )


def is_truncated(record: CallRecord) -> bool:
    """El tope de tokens cortó la respuesta antes de que sirviera.

    Sin texto (p. ej. se fue razonando), o con tool calls: el tool loop del chat no
    ejecuta las tool calls de una respuesta cortada, así que tampoco se corrigen.
    """
    if record.finish_reason != "length":
        return False
    return bool(record.tool_calls) or not record.text.strip()


async def call_model(client: LLMClient, turn: TurnRequest) -> CallRecord:
    """Una llamada con los defaults de producción, los del tool loop.

    No fija ``max_tokens`` ni ``temperature``: mide lo mismo que ve el chat. Un
    ``LlmError`` vuelve como registro de error con el nombre de la clase;
    ``ModelNotServedError`` es de configuración y se propaga.
    """
    try:
        result = await client.complete(
            model=turn.model_for(client),
            messages=turn.messages,
            tools=turn.tools,
            thinking=turn.thinking,
        )
    except ModelNotServedError:
        raise
    except LlmError as exc:
        return CallRecord(status="error", error_type=type(exc).__name__)
    return record_from_result(result)


def record_from_result(result: CompletionResult) -> CallRecord:
    """Pasa una respuesta del cliente a registro; la degradada cuenta como error."""
    if result.finish_reason == "degraded":
        return CallRecord(status="error", error_type="degraded", model_name=result.model_name)
    return CallRecord(
        status="ok",
        text=result.text,
        tool_calls=[{"name": c.name, "arguments": c.arguments} for c in result.tool_calls],
        finish_reason=result.finish_reason,
        prompt_tokens=result.prompt_tokens,
        completion_tokens=result.completion_tokens,
        model_name=result.model_name,
        latency_ms=result.latency_ms,
        has_reasoning=bool(result.reasoning),
    )


def grade_record(suite: Suite, case: Any, record: CallRecord) -> Verdict:
    """Separa lo que no llegó a contestar antes de pasarle el caso al corrector."""
    if record.status == "error":
        rejected = record.error_type in _REJECTION_ERRORS
        return Verdict(
            bucket="error",
            details=[record.error_type or "error"],
            flags=[REJECTION_FLAG] if rejected else [],
        )
    if is_truncated(record):
        return Verdict(bucket="truncated", details=["tope de tokens: respuesta cortada"])
    return suite.grade(case, record)


async def run_suite(
    client: LLMClient,
    suite: Suite,
    cases: Sequence[Any],
    *,
    repeat: int = 1,
    concurrency: int = 4,
    config: LlmRuntimeConfig | None = None,
    on_result: Callable[[CaseResult], None] | None = None,
) -> list[CaseResult]:
    """Corre cada caso ``repeat`` veces, con hasta ``concurrency`` llamadas a la vez."""
    cfg = config if config is not None else load_llm_config()
    gate = asyncio.Semaphore(concurrency)

    async def _one(case: Any, attempt: int) -> CaseResult:
        async with gate:
            record = await suite.call(client, case, cfg)
        result = CaseResult(
            case_id=case.id,
            tags=list(case.tags),
            attempt=attempt,
            record=record,
            verdict=grade_record(suite, case, record),
        )
        if on_result is not None:
            on_result(result)
        return result

    jobs = [_one(case, attempt) for case in cases for attempt in range(1, repeat + 1)]
    return list(await asyncio.gather(*jobs))
