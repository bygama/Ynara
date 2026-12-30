"""Tool loop y router con streaming real (#598): ``run_tool_loop`` y ``route`` con ``events``.

Unit, sin DB ni red: ``FakeLlmClient`` (chunks programados o resultados re-emitidos como
stream), un ``ResilientClient`` sobre fakes para el respaldo y un ``TurnEvents`` que
anota lo que emite. Cubre:

- los chunks de texto pasan tal cual como ``token`` y el texto final es su unión;
- el razonamiento sale como ``reasoning`` a medida que llega;
- una vuelta con tools emite ``step`` (``running`` y ``done`` / ``error``) con el nombre de
  la tool y nada más;
- el texto que el modelo escribe antes de una tool se retira (``discard``) y no entra en
  el texto final (#677);
- el acuse sin texto sale como un tramo más;
- el respaldo y el reintento antes del primer chunk (``ResilientClient``);
- un rechazo a mitad del stream no entra en el texto final;
- los bloques crudos del proveedor viajan a la vuelta siguiente;
- ``route()`` degradado (error del proveedor a mitad del stream o en la memoria, o todos
  los breakers abiertos) emite su fallback;
- sin ``events``, el loop no toca ``stream`` (``/v1/chat`` sin cambios).
"""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.enums import Mode
from app.llm import router as router_mod
from app.llm.actions_line import ACTIONS_LINE_PREFIX
from app.llm.clients.circuit import CircuitBreaker
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient, result_chunks
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.reranker import FakeReranker
from app.llm.clients.resilient import ResilientClient
from app.llm.context import MemoryContext
from app.llm.errors import LlmRateLimitError, LlmTimeoutError, LlmUnavailableError
from app.llm.router import _FALLBACK_TEXT, route
from app.llm.schemas import (
    ChatMessage,
    ChatRequest,
    CompletionChunk,
    CompletionResult,
    ProviderBlocks,
    ToolCall,
    ToolSpec,
)
from app.llm.tool_loop import _ACTIONS_DONE_TEXT, MAX_TOOL_ITERATIONS, run_tool_loop
from app.llm.tools.base import tool_error
from app.llm.tools.registry import ToolRegistry, default_registry
from app.llm.turn_events import SEGMENT_SEPARATOR, TurnEvents

_TOOL = "calendar.create_event"


class _Recorder:
    """Anota los eventos que emite un ``TurnEvents``."""

    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, str]]] = []
        self.turn = TurnEvents(self._emit)

    async def _emit(self, name: str, payload: dict[str, str]) -> None:
        self.events.append((name, payload))

    def names(self) -> list[str]:
        return [name for name, _ in self.events]

    def text(self) -> str:
        return "".join(p["delta"] for name, p in self.events if name == "token")

    def shown(self) -> str:
        """Lo que queda a la vista: los ``token`` desde el último ``discard``."""
        visible = ""
        for name, payload in self.events:
            if name == "discard":
                visible = ""
            elif name == "token":
                visible += payload["delta"]
        return visible

    def reasoning(self) -> str:
        return "".join(p["delta"] for name, p in self.events if name == "reasoning")

    def steps(self) -> list[dict[str, str]]:
        return [p for name, p in self.events if name == "step"]


class _CalendarTool:
    name = _TOOL
    namespace = "calendar"
    description = "crea un evento"

    def __init__(self, result: dict[str, object] | None = None) -> None:
        self._result = result or {"status": "ok", "event_id": "ev-1", "title": "dentista"}

    @property
    def parameters(self) -> dict[str, object]:
        return {"type": "object", "properties": {}}

    async def execute(self, arguments: dict[str, object]) -> dict[str, object]:
        return self._result


def _result(
    *,
    text: str = "",
    finish_reason: str = "stop",
    tool_calls: list[ToolCall] | None = None,
    reasoning: str | None = None,
) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason=finish_reason,
        tool_calls=tool_calls or [],
        prompt_tokens=10,
        completion_tokens=5,
        model_name="org/agent",
        latency_ms=1.0,
        reasoning=reasoning,
    )


def _call(name: str = _TOOL) -> ToolCall:
    return ToolCall(id="tc-1", name=name, arguments={"title": "dentista con Ana"})


def _registries(tool: _CalendarTool | None = None) -> tuple[ToolRegistry, None]:
    reg = ToolRegistry()
    reg.register(tool or _CalendarTool())  # type: ignore[arg-type]
    return (reg, None)


def _messages() -> list[ChatMessage]:
    return [
        ChatMessage(role="system", content="Sos Ynara."),
        ChatMessage(role="user", content="Agendame el dentista"),
    ]


_SPEC = ToolSpec(name=_TOOL, description="crea un evento", parameters={"type": "object"})


async def _loop(llm: Any, recorder: _Recorder | None, **kwargs: Any) -> Any:
    return await run_tool_loop(
        llm_client=llm,
        model="agente",
        messages=kwargs.pop("messages", _messages()),
        specs=kwargs.pop("specs", [_SPEC]),
        registries=kwargs.pop("registries", _registries()),
        fallback_text="fallback",
        events=recorder.turn if recorder is not None else None,
        **kwargs,
    )


# ---------------------------------------------------------------------------
# Texto y razonamiento
# ---------------------------------------------------------------------------


async def test_text_chunks_pass_through_as_tokens() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="Ho"),
            CompletionChunk(delta_text="la, "),
            CompletionChunk(delta_text="¿todo bien?", finish_reason="stop"),
        ]
    )
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert [p["delta"] for n, p in recorder.events if n == "token"] == ["Ho", "la, ", "¿todo bien?"]
    assert result.text == "Hola, ¿todo bien?" == recorder.text()
    assert result.finish_reason == "stop"
    assert fake.complete_calls == []
    assert len(fake.stream_calls) == 1


async def test_an_echoed_actions_line_never_reaches_the_stream() -> None:
    """Si el modelo imita la línea del registro, no sale ni su comienzo (va de a 3)."""
    echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=x]"
    text = f"Listo.\n\n{echo}"
    fake = FakeLlmClient(models=frozenset({"agente"}))
    pieces = [text[i : i + 3] for i in range(0, len(text), 3)]
    fake.queue_chunks(
        [CompletionChunk(delta_text=p) for p in pieces[:-1]]
        + [CompletionChunk(delta_text=pieces[-1], finish_reason="stop")]
    )
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.text() == "Listo.\n\n"
    assert not any("[" in p["delta"] for n, p in recorder.events if n == "token")
    # El texto del turno sale ya sin la línea (el tool loop la saca de cada llamada).
    assert result.text == "Listo."


async def test_an_echo_only_first_segment_does_not_swallow_the_next_ones() -> None:
    """El primer tramo es solo el eco (sin salto final): los tramos siguientes salen igual."""
    echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=x]"
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text=echo, finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="Listo, te agendé el café."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.text() == "Listo, te agendé el café."
    assert result.text == "Listo, te agendé el café."
    assert [n for n in recorder.names() if n == "step"] == ["step", "step"]


async def test_an_echo_only_final_text_falls_through_to_the_rescue_call() -> None:
    """Tras una tool, un texto final que es solo el eco cuenta como vacío: va al rescate."""
    echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=x]"
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text=echo))
    fake.queue_result(_result(text="Te agendé el dentista."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert len(fake.stream_calls) == 3
    assert fake.stream_calls[-1]["tool_choice"] == "none"
    assert result.text == "Te agendé el dentista." == recorder.text()


async def test_an_echo_only_final_text_gets_the_acknowledgement() -> None:
    """Si el rescate también vuelve solo con el eco, sale el acuse determinista."""
    echo = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=x]"
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text=echo))
    fake.queue_result(_result(text=f"- {echo}"))

    result = await _loop(fake, None)

    assert result.text == _ACTIONS_DONE_TEXT


async def test_reasoning_deltas_come_out_as_they_arrive() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="", reasoning_delta="Pienso "),
            CompletionChunk(delta_text="", reasoning_delta="un poco."),
            CompletionChunk(delta_text="Listo.", finish_reason="stop"),
        ]
    )
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.names() == ["reasoning", "reasoning", "token"]
    assert recorder.reasoning() == "Pienso un poco." == result.reasoning
    assert result.text == "Listo."


# ---------------------------------------------------------------------------
# Vueltas con tools: step por tool
# ---------------------------------------------------------------------------


async def test_tool_iteration_emits_steps_with_the_tool_name_only() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="Te agendé el dentista."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.steps() == [
        {"tool": _TOOL, "status": "running"},
        {"tool": _TOOL, "status": "done"},
    ]
    names = recorder.names()
    # Los dos step van antes del texto de la segunda vuelta.
    assert names.index("token") > max(i for i, n in enumerate(names) if n == "step")
    # Regla #4a: ni los argumentos ni el resultado de la tool viajan en los eventos.
    raw = repr(recorder.events)
    assert "Ana" not in raw
    assert "ev-1" not in raw
    assert result.text == "Te agendé el dentista." == recorder.text()
    assert [a["name"] for a in result.actions] == [_TOOL]
    assert len(fake.stream_calls) == 2


async def test_failed_tool_emits_an_error_step() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="No pude agendarlo."))
    recorder = _Recorder()
    failing = _CalendarTool(result=tool_error("execution_error", "fallo la tool"))

    await _loop(fake, recorder, registries=_registries(failing))

    assert recorder.steps() == [
        {"tool": _TOOL, "status": "running"},
        {"tool": _TOOL, "status": "error"},
    ]


@pytest.mark.parametrize(
    "result",
    [
        {"status": "confirmation_required", "created": False},
        {"status": "confirmation_required", "target": {}},
        {"id": "ev-1", "created": False},
        {"id": "ev-1", "changed": False},
    ],
)
async def test_a_tool_that_changed_nothing_says_so_in_its_step(result: dict[str, Any]) -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="Ya lo tenías."))
    recorder = _Recorder()

    await _loop(fake, recorder, registries=_registries(_CalendarTool(result=result)))

    assert [step["status"] for step in recorder.steps()] == ["running", "no_effect"]


async def test_unknown_tool_name_emits_no_step() -> None:
    """Un nombre que el modelo inventó no es un identificador del registry: no viaja."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call("algo.inventado")]))
    fake.queue_result(_result(text="Perdón."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.steps() == []
    assert result.actions[0]["result"]["error"]["code"] == "unknown_tool"


async def test_text_before_the_tool_is_discarded_and_not_kept() -> None:
    """Lo que el modelo escribe antes de una tool se retira antes del step y no se guarda."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _result(
            text="No dijo hora, así que va a las 09:00.",
            finish_reason="tool_calls",
            tool_calls=[_call()],
        )
    )
    fake.queue_result(_result(text="Listo, quedó para el lunes."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    names = recorder.names()
    # Salió en vivo (no se sabía que venía una tool) y se retira antes del primer step.
    assert names.index("token") < names.index("discard") < names.index("step")
    assert names.count("discard") == 1
    assert result.text == "Listo, quedó para el lunes." == recorder.shown()
    # El tramo siguiente no arranca con el separador del retirado.
    assert not recorder.shown().startswith(SEGMENT_SEPARATOR)
    # El modelo sí ve su texto en el historial de la vuelta.
    assistant = next(m for m in fake.stream_calls[1]["messages"] if m.role == "assistant")
    assert assistant.content == "No dijo hora, así que va a las 09:00."


async def test_every_pre_tool_text_of_a_multi_step_turn_is_discarded() -> None:
    """Texto, tool, texto, tool, texto final: queda solo el final."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _result(text="Primero miro.", finish_reason="tool_calls", tool_calls=[_call()])
    )
    fake.queue_result(
        _result(text="Ahora agendo.", finish_reason="tool_calls", tool_calls=[_call()])
    )
    fake.queue_result(_result(text="Te agendé el dentista."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert recorder.names().count("discard") == 2
    assert result.text == "Te agendé el dentista." == recorder.shown()


async def test_text_before_an_unknown_tool_is_discarded_too() -> None:
    """Sin step (tool inventada), el texto previo igual se retira."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _result(text="Uso algo.", finish_reason="tool_calls", tool_calls=[_call("algo.inventado")])
    )
    fake.queue_result(_result(text="Perdón, no pude."))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert result.text == "Perdón, no pude." == recorder.shown()


@pytest.mark.parametrize("streaming", [True, False])
async def test_hitting_the_iteration_cap_keeps_no_pre_tool_text(streaming: bool) -> None:
    """Con el guard agotado, la nota previa a la última tool tampoco se guarda: responde
    la completion forzada (ADR-040)."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    for i in range(MAX_TOOL_ITERATIONS):
        fake.queue_result(
            _result(
                text=f"Nota {i}: no dijo hora.", finish_reason="tool_calls", tool_calls=[_call()]
            )
        )
    fake.queue_result(_result(text="Te agendé el dentista."))
    recorder = _Recorder() if streaming else None

    result = await _loop(fake, recorder)

    assert result.text == "Te agendé el dentista."
    if recorder is not None:
        assert recorder.shown() == result.text


async def test_a_turn_without_text_before_the_tool_sends_no_discard() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="Te agendé el dentista."))
    recorder = _Recorder()

    await _loop(fake, recorder)

    assert "discard" not in recorder.names()


async def test_only_pre_tool_text_ends_in_the_acknowledgement() -> None:
    """Si el único texto era el previo a la tool, la persona ve el acuse, sin separador."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(
        _result(text="Dale, lo agendo.", finish_reason="tool_calls", tool_calls=[_call()])
    )
    fake.queue_result(_result(text=""))  # corta sin texto
    fake.queue_result(_result(text=""))  # la confirmación forzada tampoco trae texto
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert result.text == _ACTIONS_DONE_TEXT == recorder.shown()


async def test_a_refusal_after_a_tool_keeps_only_the_acknowledgement() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    # Los chunks programados salen antes que los resultados: la primera vuelta también.
    first = _result(text="Dale, lo agendo.", finish_reason="tool_calls", tool_calls=[_call()])
    fake.queue_chunks(list(result_chunks(first)))
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="Bueno, te"),
            CompletionChunk(delta_text="", finish_reason="content_filter"),
        ]
    )
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert result.finish_reason == "content_filter"
    assert result.text == _ACTIONS_DONE_TEXT
    # El parcial rechazado se ve hasta el done (la web lo saca con el finish_reason).
    assert recorder.shown() == f"Bueno, te{SEGMENT_SEPARATOR}{_ACTIONS_DONE_TEXT}"


async def test_a_turn_without_tools_streams_with_no_discard() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="Hola, ¿todo bien?"))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert "discard" not in recorder.names()
    assert result.text == "Hola, ¿todo bien?" == recorder.shown()


async def test_a_cut_answer_streams_as_is_and_keeps_length() -> None:
    """Cortada por ``max_tokens``: sin aviso del backend; la web lo marca (ADR-039 D5)."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="Primero, lo que tenés", finish_reason="length"))
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    expected = "Primero, lo que tenés"
    assert result.text == expected == recorder.text()
    assert result.finish_reason == "length"


async def test_ack_without_text_comes_out_as_one_more_segment() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text=""))  # corta sin texto
    fake.queue_result(_result(text=""))  # la confirmación forzada tampoco trae texto
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert result.text == _ACTIONS_DONE_TEXT == recorder.text()
    # La confirmación forzada también va por stream, sin poder llamar tools.
    assert fake.stream_calls[-1]["tool_choice"] == "none"


async def test_provider_blocks_travel_to_the_next_iteration() -> None:
    """Los bloques crudos del stream (ADR-031 D5) quedan en el ``assistant`` de la vuelta."""
    blocks = ProviderBlocks(provider="claude", blocks=[{"type": "thinking", "signature": "s"}])
    fake = FakeLlmClient(models=frozenset({"agente"}))
    tool_delta = {
        "choices": [
            {
                "index": 0,
                "delta": {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "tc-1",
                            "type": "function",
                            "function": {"name": _TOOL, "arguments": "{}"},
                        }
                    ]
                },
            }
        ]
    }
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="", tool_call_delta=tool_delta),
            CompletionChunk(delta_text="", finish_reason="tool_calls"),
            CompletionChunk(delta_text="", provider_blocks=blocks),
        ]
    )
    fake.queue_result(_result(text="Hecho."))
    recorder = _Recorder()

    await _loop(fake, recorder)

    second_messages = fake.stream_calls[1]["messages"]
    assistant = next(m for m in second_messages if m.role == "assistant")
    assert assistant.provider_blocks == blocks
    assert [c.name for c in assistant.tool_calls or []] == [_TOOL]


async def test_refused_partial_text_is_not_kept() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="Bueno, te"),
            CompletionChunk(delta_text="", finish_reason="content_filter"),
        ]
    )
    recorder = _Recorder()

    result = await _loop(fake, recorder)

    assert result.finish_reason == "content_filter"
    # El parcial ya se mostró, pero el texto que se guarda es el fallback.
    assert result.text == "fallback"
    assert "Bueno, te" not in result.text


async def test_without_events_the_loop_does_not_stream() -> None:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(finish_reason="tool_calls", tool_calls=[_call()]))
    fake.queue_result(_result(text="Listo."))

    result = await _loop(fake, None)

    assert result.text == "Listo."
    assert fake.stream_calls == []
    assert len(fake.complete_calls) == 2


# ---------------------------------------------------------------------------
# Respaldo antes del primer chunk (ResilientClient)
# ---------------------------------------------------------------------------


class _FakeSleep:
    """``sleep`` async fake del ``ResilientClient``: anota cada espera, no duerme."""

    def __init__(self) -> None:
        self.delays: list[float] = []

    async def __call__(self, delay: float) -> None:
        self.delays.append(delay)


def _resilient(*clients: FakeLlmClient, sleep: _FakeSleep | None = None) -> ResilientClient:
    return ResilientClient(
        ClientPool(list(clients), FirstHealthy()),  # type: ignore[arg-type]
        sleep=sleep or _FakeSleep(),
        breaker_factory=lambda: CircuitBreaker(failure_threshold=1, recovery_timeout_s=30.0),
    )


async def test_fallback_before_the_first_chunk_streams_from_the_backup() -> None:
    primary = FakeLlmClient(models=frozenset({"agente"}))
    primary.queue_stream_error(LlmRateLimitError("429"))  # sin Retry-After: al respaldo
    backup = FakeLlmClient(models=frozenset({"agente"}))
    backup.queue_result(_result(text="Hola desde el respaldo."))
    client = _resilient(primary, backup)
    recorder = _Recorder()

    result = await _loop(client, recorder)

    assert result.text == "Hola desde el respaldo." == recorder.text()
    assert len(primary.stream_calls) == 1
    assert len(backup.stream_calls) == 1


# ---------------------------------------------------------------------------
# route(): turno degradado en streaming
# ---------------------------------------------------------------------------


def _empty_ctx() -> MemoryContext:
    return MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )


async def _route(llm: Any, recorder: _Recorder, *, embedder: Any = None) -> Any:
    return await route(
        ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-1"),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=llm,
        embedder=embedder or FakeEmbeddingClient(),
        reranker=FakeReranker(),
        events=recorder.turn,
    )


async def test_route_degrades_mid_stream_and_emits_its_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_kw: _empty_ctx())
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_chunks([CompletionChunk(delta_text="Hola, "), LlmTimeoutError("corte")])
    recorder = _Recorder()

    resp = await _route(fake, recorder)

    assert resp.finish_reason == "degraded"
    assert resp.text == _FALLBACK_TEXT
    assert recorder.text() == f"Hola, {SEGMENT_SEPARATOR}{_FALLBACK_TEXT}"


async def test_route_degrades_on_memory_failure_and_emits_its_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        router_mod,
        "render_context_block",
        AsyncMock(side_effect=LlmUnavailableError("embeddings caidos")),
    )
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    recorder = _Recorder()

    resp = await _route(fake, recorder)

    assert resp.finish_reason == "degraded"
    assert recorder.text() == _FALLBACK_TEXT
    assert fake.stream_calls == []


async def test_route_streams_the_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_kw: _empty_ctx())
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="Hola, ¿cómo va?"))
    recorder = _Recorder()

    resp = await _route(fake, recorder)

    assert resp.text == "Hola, ¿cómo va?" == recorder.text()
    assert resp.finish_reason == "stop"
    # Conversacional: sin tools ni steps.
    assert recorder.steps() == []
    assert fake.stream_calls[0]["tools"] is None


async def test_route_waits_a_short_retry_after_and_does_not_degrade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Un solo proveedor con un 429 pasajero: se espera y el turno sale entero."""
    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_kw: _empty_ctx())
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_stream_error(LlmRateLimitError("429", retry_after_s=1.0))
    fake.queue_result(_result(text="Hola, ¿cómo va?"))
    sleep = _FakeSleep()
    recorder = _Recorder()

    resp = await _route(_resilient(fake, sleep=sleep), recorder)

    assert resp.finish_reason == "stop"
    assert resp.text == "Hola, ¿cómo va?" == recorder.text()
    assert sleep.delays == [1.0]
    assert len(fake.stream_calls) == 2


async def test_route_degrades_at_once_when_every_breaker_is_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sin un proveedor disponible no se llama a nadie: el fallback sale enseguida."""
    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_kw: _empty_ctx())
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    client = _resilient(fake)
    client._breakers[id(fake)].record_failure()  # umbral 1: abre
    recorder = _Recorder()

    resp = await _route(client, recorder)

    assert resp.finish_reason == "degraded"
    assert recorder.text() == _FALLBACK_TEXT
    assert fake.stream_calls == []
