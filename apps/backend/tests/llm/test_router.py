"""Tests de app/llm/router.py (M8 Ola 1).

UNIT (sin DB, sin marker): testean los caminos de ``route()`` que no requieren
memoria sembrada (overflow -> fallback, session_id generado, alias
correcto) y que ``route()`` consume el presupuesto publico ``context_budget``
de ``app.llm.context`` (la formula del presupuesto se testea en
``test_context.py``). Usan ``FakeLlmClient`` +
``FakeEmbeddingClient`` + ``FakeReranker`` + un ``AsyncSession`` mockeado
(los stores no llegan a ejecutar query porque el modo no tiene layers o
porque la search se mockea). La config se inyecta para no depender del
``ynara.config.json`` real... salvo donde queremos el contrato real.

INTEGRATION (@pytest.mark.integration, db_session): siembran user + memorias
reales y verifican el flujo end-to-end por modo:
- conversacional (vida): lee memoria por prompt (el system prompt del complete_calls
  contiene el bloque de contexto), specs vacios, 1 vuelta, devuelve text.
- agente (productividad): tool loop con memory.search, actions poblado,
  alias 'agente' en complete_calls.
- session_id generado si request.session_id is None.
- Overflow -> ChatResponse con fallback, sin excepcion.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.enums import MemoryLayer, Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import load_llm_config
from app.llm.errors import (
    EmbeddingDimensionError,
    LlmAuthError,
    LlmBadRequestError,
    LlmContextOverflowError,
    LlmError,
    LlmOverloadedError,
    LlmRateLimitError,
    LlmTimeoutError,
    LlmUnavailableError,
    ModelNotServedError,
    ToolParsingError,
)
from app.llm.prompts.loader import load_prompt
from app.llm.router import route
from app.llm.schemas import (
    ChatRequest,
    ChatResponse,
    CompletionResult,
    MemoryRef,
    ToolCall,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _result(
    *,
    text: str = "hola",
    finish_reason: str = "stop",
    tool_calls: list[ToolCall] | None = None,
    model_name: str = "org/agent",
) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason=finish_reason,
        tool_calls=tool_calls or [],
        prompt_tokens=10,
        completion_tokens=5,
        model_name=model_name,
        latency_ms=42.0,
    )


def _cfg() -> Any:
    """Config real del ynara.config.json (contrato de producto)."""
    return load_llm_config()


def _now() -> datetime:
    return datetime.now(tz=UTC)


# ---------------------------------------------------------------------------
# UNIT: route() consume el presupuesto publico context_budget
# ---------------------------------------------------------------------------


def test_router_imports_public_budget_not_private() -> None:
    """``route()`` consume las publicas de ``app.llm.context`` (desacople P2.2).

    Guardia del refactor: el router NO debe reimplementar el presupuesto ni
    importar el privado ``_estimate_tokens``. La unica sede de la formula es
    ``app.llm.context.context_budget`` (testeada en ``test_context.py``).
    """
    from app.llm import context as ctx_mod
    from app.llm import router as router_mod

    # La pública vive en context y el router la importa (mismo objeto).
    assert router_mod.context_budget is ctx_mod.context_budget
    # El router ya NO expone la duplicada ni el privado promovido.
    assert not hasattr(router_mod, "_context_budget")
    assert not hasattr(router_mod, "_estimate_tokens")


@pytest.mark.asyncio
async def test_route_uses_context_budget_for_render(monkeypatch: pytest.MonkeyPatch) -> None:
    """``route()`` calcula el budget con ``context_budget`` y se lo pasa a
    ``render_context_block`` tal cual (sin recalcular la cuenta en el router).
    """
    from app.llm import router as router_mod
    from app.llm.context import MemoryContext, context_budget
    from app.llm.tools.registry import default_registry

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="ok", finish_reason="stop", model_name="org/chat"))

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )

    captured: dict[str, int] = {}

    async def _fake_render(_ctx: Any, *, query: str, budget_tokens: int) -> str:
        captured["budget"] = budget_tokens
        return ""

    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    monkeypatch.setattr(router_mod, "render_context_block", _fake_render)

    cfg = _cfg()
    model_cfg = cfg.model_for_mode(Mode.VIDA.value)
    context_tokens = model_cfg.context_tokens
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from app.llm.prompts.datetime_context import build_now_preamble
    from app.llm.prompts.loader import load_prompt

    # El budget reserva el prompt del modo + el preambulo de fecha (route() arma la base
    # ANTES del budget para no sobre-asignar el bloque de memoria). Se fija current_now para
    # que el preambulo sea determinista y el expected coincida con lo que recibe render.
    fixed = datetime(2026, 7, 22, 18, 30, tzinfo=ZoneInfo("America/Argentina/Buenos_Aires"))
    # ``current_now`` ahora acepta ``tz``: el stub ignora el arg y devuelve el fijo.
    monkeypatch.setattr(router_mod, "current_now", lambda *_a, **_k: fixed)
    # route() ahora nombra el huso (``tz_label=tz``, default APP_TIMEZONE): el budget se
    # mide contra la MISMA base que arma route (prompt fijo primero, preámbulo después),
    # así que el expected la replica.
    base_system = (
        f"{load_prompt(Mode.VIDA)}"
        f"\n\n{build_now_preamble(fixed, tz_label='America/Argentina/Buenos_Aires')}"
    )
    expected = context_budget(context_tokens=context_tokens, system_prompt=base_system)

    try:
        await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-budget"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            config=cfg,
        )
    finally:
        router_mod.build_memory_context = original

    assert captured["budget"] == expected


# ---------------------------------------------------------------------------
# UNIT: recuerdos a mano (B8) y memoria en pausa (B9)
# ---------------------------------------------------------------------------


def _ctx_that_recalls(
    monkeypatch: pytest.MonkeyPatch, refs: list[MemoryRef], captured: dict[str, Any]
) -> None:
    """``build_memory_context`` falso cuyo render deja ``refs`` en ``ctx.recalled``."""
    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )

    def _build(**kwargs: Any) -> MemoryContext:
        captured.update(kwargs)
        return ctx

    async def _render(render_ctx: Any, *, query: str, budget_tokens: int) -> str:
        render_ctx.recalled[:] = refs
        return "bloque"

    monkeypatch.setattr(router_mod, "build_memory_context", _build)
    monkeypatch.setattr(router_mod, "render_context_block", _render)


@pytest.mark.asyncio
async def test_route_returns_the_recalled_refs(monkeypatch: pytest.MonkeyPatch) -> None:
    refs = [
        MemoryRef(layer=MemoryLayer.SEMANTIC, ref=str(uuid.uuid4())),
        MemoryRef(layer=MemoryLayer.PROCEDURAL, ref="tono"),
    ]
    captured: dict[str, Any] = {}
    _ctx_that_recalls(monkeypatch, refs, captured)
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="ok", model_name="org/chat"))

    resp = await route(
        ChatRequest(text="hola", mode=Mode.VIDA, session_id="s"),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.memory_refs == refs
    # Sin pausa, el contexto se arma como siempre.
    assert captured["memory_paused"] is False


@pytest.mark.asyncio
async def test_route_degraded_turn_has_no_refs(monkeypatch: pytest.MonkeyPatch) -> None:
    refs = [MemoryRef(layer=MemoryLayer.SEMANTIC, ref=str(uuid.uuid4()))]
    _ctx_that_recalls(monkeypatch, refs, {})
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(LlmUnavailableError("caido"))

    resp = await route(
        ChatRequest(text="hola", mode=Mode.VIDA, session_id="s"),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.finish_reason == "degraded"
    assert resp.memory_refs == []


@pytest.mark.asyncio
async def test_route_passes_memory_paused_to_the_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    _ctx_that_recalls(monkeypatch, [], captured)
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="ok"))

    await route(
        ChatRequest(text="hola", mode=Mode.PRODUCTIVIDAD, session_id="s"),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
        memory_paused=True,
    )

    assert captured["memory_paused"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("mode", "paused", "expected"),
    [
        (Mode.VIDA, True, True),
        (Mode.VIDA, False, False),
        # Productividad se entera por la tool de memoria.
        (Mode.PRODUCTIVIDAD, True, False),
    ],
)
async def test_the_pause_goes_in_the_turn_and_not_in_the_cached_prompt(
    monkeypatch: pytest.MonkeyPatch, mode: Mode, paused: bool, expected: bool
) -> None:
    _ctx_that_recalls(monkeypatch, [], {})
    fake = FakeLlmClient(models=frozenset({"agente", "conversacional"}))
    fake.queue_result(_result(text="ok"))

    await route(
        ChatRequest(text="soy celíaca", mode=mode, session_id="s"),
        session=MagicMock(),
        user_id=uuid.uuid4(),
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
        memory_paused=paused,
    )

    messages = fake.complete_calls[0]["messages"]
    assert messages[0].content == load_prompt(mode)
    assert ("no ofrezcas recordar nada" in messages[-1].content) is expected


# ---------------------------------------------------------------------------
# UNIT: intencion de razonamiento por rol (ADR-028 D3, que sigue a ADR-012 D4; #205)
# ---------------------------------------------------------------------------


def test_thinking_for_role() -> None:
    """``_thinking_for_role`` mapea rol -> intencion de razonamiento (ADR-028 D3).

    Cubre tambien la rama ``None`` (rol desconocido), inalcanzable en runtime
    porque la config tipa ``role`` como ``Literal``, pero presente como fail-safe
    que no rompe el turno.
    """
    from app.llm.router import _thinking_for_role

    assert _thinking_for_role("conversational") is False
    assert _thinking_for_role("agent") is True
    assert _thinking_for_role("otro") is None


@pytest.mark.asyncio
async def test_route_conversational_mode_disables_thinking() -> None:
    """Modo conversacional (VIDA -> conversacional) deriva ``thinking=False`` al complete.

    El conversacional no razona: responde directo (un modelo que razona puede
    dejar el content vacio).
    """
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="hola", finish_reason="stop", model_name="org/chat"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-think-conv"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            config=_cfg(),
        )
    finally:
        router_mod.build_memory_context = original

    assert fake.complete_calls[0]["thinking"] is False


@pytest.mark.asyncio
async def test_route_agent_mode_enables_thinking() -> None:
    """Modo agente (PRODUCTIVIDAD -> agente) deriva ``thinking=True`` al complete.

    El agente razona para planificar tool calls.
    """
    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="listo", finish_reason="stop", model_name="org/agent"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        await route(
            ChatRequest(text="hola", mode=Mode.PRODUCTIVIDAD, session_id="sess-think-agent"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            config=_cfg(),
        )
    finally:
        router_mod.build_memory_context = original

    assert fake.complete_calls[0]["thinking"] is True


# ---------------------------------------------------------------------------
# UNIT: preambulo de fecha/hora actual en el system (gap E2E)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_route_injects_datetime_preamble_in_system() -> None:
    """``route()`` suma el preambulo de fecha/hora actual al system prompt.

    Cierra el gap E2E: sin esto el modelo no podia resolver "mañana"/"el lunes" al
    agendar. Se parchea ``current_now`` a una fecha fija para verificar el string
    determinista que llega al complete(). El preambulo va despues del prompt del modo
    (lo fijo primero, por la cache de prefijos del proveedor).
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.prompts.loader import load_prompt
    from app.llm.tools.registry import default_registry

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="ok", finish_reason="stop", model_name="org/chat"))

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    fixed = datetime(2026, 7, 22, 18, 30, tzinfo=ZoneInfo("America/Argentina/Buenos_Aires"))

    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr(router_mod, "current_now", lambda *_a, **_k: fixed)
            await route(
                ChatRequest(text="agendame gym mañana 18hs", mode=Mode.VIDA, session_id="s-dt"),
                session=MagicMock(),
                user_id=uuid.uuid4(),
                llm_client=fake,
                embedder=FakeEmbeddingClient(),
                reranker=FakeReranker(),
                config=_cfg(),
            )
    finally:
        router_mod.build_memory_context = original

    fixed_msg, turn_msg = fake.complete_calls[0]["messages"]
    # El system es solo el prompt del modo; el preambulo abre el mensaje actual, antes del
    # texto del usuario (ADR-039 D1: lo variable va despues del historial).
    assert (fixed_msg.role, fixed_msg.content) == ("system", load_prompt(Mode.VIDA))
    assert turn_msg.role == "user"
    assert turn_msg.content.startswith("<turn_context>\n")
    assert "Fecha y hora actual: " in turn_msg.content
    # 2026-07-22 cae miércoles (el dia se deriva con weekday(), no se hardcodea). El
    # preámbulo ahora nombra el huso (``tz_label``) en vez de la frase genérica "hora local".
    assert (
        "miércoles 22 de julio de 2026, 18:30 "
        "(hora de America/Argentina/Buenos_Aires, offset UTC-03:00)" in turn_msg.content
    )
    assert "resolver fechas relativas" in turn_msg.content
    assert turn_msg.content.endswith("</turn_context>\n\nagendame gym mañana 18hs")


@pytest.mark.asyncio
async def test_route_system_keeps_fixed_prefix_for_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lo fijo va en el system y lo variable (fecha y memoria) en el mensaje actual.

    Es lo que aprovecha la cache de prefijos del proveedor: dos turnos con distinta hora
    y distinto bloque de memoria comparten entero el prompt del modo, y el historial que
    va despues tampoco cambia. Si la fecha volviera al system, el prefijo cambiaria cada
    minuto.
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.prompts.loader import load_prompt
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )

    async def _fake_render(_ctx: Any, *, query: str, budget_tokens: int) -> str:
        return f"## Contexto de memoria\n- recuerdo sobre {query}"

    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_kw: empty_ctx)
    monkeypatch.setattr(router_mod, "render_context_block", _fake_render)

    tz = ZoneInfo("America/Argentina/Buenos_Aires")
    turns = [
        (datetime(2026, 7, 22, 18, 30, tzinfo=tz), "primer mensaje"),
        (datetime(2026, 7, 22, 18, 31, tzinfo=tz), "segundo mensaje"),
    ]
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fixed: list[str] = []
    systems: list[str] = []
    for now, text in turns:
        fake.queue_result(_result(text="ok", finish_reason="stop", model_name="org/chat"))
        monkeypatch.setattr(router_mod, "current_now", lambda *_a, _now=now, **_k: _now)
        await route(
            ChatRequest(text=text, mode=Mode.VIDA, session_id="s-cache"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            config=_cfg(),
        )
        fixed_msg, turn_msg = fake.complete_calls[-1]["messages"]
        assert (fixed_msg.role, fixed_msg.cache_breakpoint) == ("system", True)
        assert turn_msg.role == "user"
        fixed.append(fixed_msg.content)
        systems.append(turn_msg.content)

    prompt = load_prompt(Mode.VIDA)
    for turn, (_now, text) in zip(systems, turns, strict=True):
        # Orden del contexto del turno: preambulo de fecha -> bloque de memoria -> texto.
        date_at = turn.index("Fecha y hora actual: ")
        memory_at = turn.index("## Contexto de memoria")
        assert date_at < memory_at < turn.index(f"recuerdo sobre {text}\n</turn_context>")
        assert turn.endswith(f"</turn_context>\n\n{text}")
    # Lo variable cambia entre turnos; el system fijo (el prompt del modo) no.
    assert systems[0] != systems[1]
    assert fixed == [prompt, prompt]


@pytest.mark.asyncio
async def test_route_splices_history_between_system_and_user() -> None:
    """``route()`` inserta el historial multi-turno entre el system y el mensaje actual.

    Sin esto el modelo recibía solo [system, user_actual] y trataba cada turno como una
    persona nueva (nota (b) del router, ahora resuelta). Se le pasa un historial y se
    verifica que llega al complete() en orden cronológico, con roles correctos, ENTRE el
    system y el user actual (que va último).
    """
    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.schemas import ChatMessage
    from app.llm.tools.registry import default_registry

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="Te llamás Mateo.", finish_reason="stop", model_name="org/chat"))

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    history = [
        ChatMessage(role="user", content="me llamo Mateo"),
        ChatMessage(role="assistant", content="Hola Mateo, anotado."),
    ]

    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        await route(
            ChatRequest(text="¿cómo me llamo?", mode=Mode.VIDA, session_id="s-hist"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            history=history,
            config=_cfg(),
        )
    finally:
        router_mod.build_memory_context = original

    messages = fake.complete_calls[0]["messages"]
    assert messages[0].role == "system"
    # Historial entre el system y el mensaje actual, en orden cronológico:
    assert (messages[1].role, messages[1].content) == ("user", "me llamo Mateo")
    assert (messages[2].role, messages[2].content) == ("assistant", "Hola Mateo, anotado.")
    # El último del historial cierra el prefijo que se cachea entre turnos; solo él.
    assert [m.cache_breakpoint for m in messages] == [True, False, True, False]
    # El mensaje actual va ÚLTIMO, con el contexto del turno adelante:
    assert messages[-1].role == "user"
    assert messages[-1].content.endswith("</turn_context>\n\n¿cómo me llamo?")
    assert len(messages) == 4


# ---------------------------------------------------------------------------
# UNIT: overflow / errores permanentes -> fallback (sin DB)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_overflow_returns_fallback_not_exception() -> None:
    """Overflow -> ChatResponse con fallback, no excepcion.

    Se parchea ``build_memory_context`` para devolver un contexto sin stores
    activos (asi no se toca DB en este test puro): el foco es la captura del
    overflow, no la inyeccion de memoria (cubierta por los integration).
    """
    from app.llm.router import _FALLBACK_TEXT

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(LlmContextOverflowError("contexto excedido"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-1"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.text == _FALLBACK_TEXT
    assert resp.actions == []
    assert resp.session_id == "sess-1"
    # Overflow se captura via `except LlmError` (raiz) -> finish_reason='degraded'
    assert resp.finish_reason == "degraded"


@pytest.mark.asyncio
async def test_bad_request_error_returns_fallback() -> None:
    """Un LlmBadRequestError generico (no overflow) tambien cae al fallback."""
    from app.llm.router import _FALLBACK_TEXT

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(LlmBadRequestError("request invalido"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.text == _FALLBACK_TEXT
    assert resp.finish_reason == "degraded"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "transient_exc",
    [
        LlmTimeoutError("timeout"),
        LlmUnavailableError("instancia caida"),
        LlmOverloadedError("429"),
    ],
)
async def test_transient_error_returns_fallback(transient_exc: LlmError) -> None:
    """Un error transitorio (timeout / instancia caida / sobrecarga) tambien degrada.

    P0.2: con un cliente LLM pelado (sin ResilientClient de por medio) que lanza
    directamente un error transitorio, ``route()`` lo captura via ``except
    LlmError`` y DEVUELVE una ``ChatResponse`` degradada en vez de propagar la
    excepcion (que aguas arriba seria un 500). Asi la promesa "route() nunca
    propaga una excepcion de infra al caller" se cumple con cualquier cliente.
    """
    from app.llm.router import _FALLBACK_TEXT

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(transient_exc)

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-transient"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.text == _FALLBACK_TEXT
    assert resp.actions == []
    assert resp.session_id == "sess-transient"
    assert resp.finish_reason == "degraded"


@pytest.mark.asyncio
async def test_model_not_served_propagates() -> None:
    """P0.2: ``ModelNotServedError`` NO degrada — propaga (config/deploy roto).

    Un modelo no servido es una misconfiguracion de deploy, no una degradacion del
    modelo: debe subir como 500 alertable, no enmascararse como un turno 'degraded'
    que el usuario veria como respuesta normal. ``route()`` lo RE-LANZA (a diferencia
    del resto de la familia ``LlmError``, que degrada).
    """
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(ModelNotServedError("agente"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        with pytest.raises(ModelNotServedError):
            await route(
                ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-notserved"),
                session=MagicMock(),
                user_id=uuid.uuid4(),
                llm_client=fake,
                embedder=FakeEmbeddingClient(),
                reranker=FakeReranker(),
            )
    finally:
        router_mod.build_memory_context = original


@pytest.mark.asyncio
async def test_semantic_tool_parsing_error_degrades() -> None:
    """P0.2: un error SEMANTICO (``ToolParsingError``) tambien degrada.

    Una tool call malformada del modelo (p.ej. ``arguments`` que no es JSON) sale de
    ``complete()`` como ``ToolParsingError`` (subclase de ``LlmError``); ``route()``
    la captura y degrada en vez de propagar un 500, dejando constancia en el log
    (solo ``type(exc).__name__``). Fija el contrato de la familia semantica.
    """
    from app.llm.router import _FALLBACK_TEXT

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(ToolParsingError("hermes"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="sess-semantic"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.text == _FALLBACK_TEXT
    assert resp.finish_reason == "degraded"


# ---------------------------------------------------------------------------
# UNIT: falla de los embeddings al recuperar la memoria -> fallback (sin DB)
# ---------------------------------------------------------------------------

# Texto con forma de dato de usuario: no puede aparecer en los logs.
_USER_TEXT = "el martes tengo turno con la psicologa"


def _failing_embedder(error: Exception) -> MagicMock:
    """Embedder que falla como el proveedor de embeddings (sin red)."""
    embedder = MagicMock()
    embedder.embed = AsyncMock(side_effect=error)
    return embedder


def _empty_session() -> MagicMock:
    """Sesion sin filas: la consulta procedural corre mientras se embeddea el mensaje."""
    result = MagicMock()
    result.scalars.return_value.all.return_value = []
    session = MagicMock()
    session.execute = AsyncMock(return_value=result)
    return session


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("mode", "error"),
    [
        (Mode.MEMORIA, LlmRateLimitError("HTTP 429", retry_after_s=3.0)),
        (Mode.PRODUCTIVIDAD, LlmUnavailableError("HTTP 503")),
        (Mode.ESTUDIO, LlmTimeoutError("timeout HTTP")),
        (Mode.BIENESTAR, LlmAuthError("HTTP 401")),
        (Mode.MEMORIA, EmbeddingDimensionError("768", expected=1024, received=768)),
    ],
    ids=["memoria-429", "productividad-503", "estudio-timeout", "bienestar-401", "dimension"],
)
async def test_memory_retrieval_error_degrades_the_turn(
    mode: Mode, error: LlmError, caplog: pytest.LogCaptureFixture
) -> None:
    """Si los embeddings fallan al recuperar la memoria, el turno degrada sin llamar al modelo.

    Las busquedas semantica y episodica embeddean el mensaje antes de armar el contexto
    (los cuatro modos que no son vida). Un error del proveedor de embeddings degrada el
    turno con el MISMO ``ChatResponse`` que un error del modelo, en vez de salir de
    ``route()`` como un 500. Tampoco se sigue con el bloque de memoria vacio: en los modos
    que leen la memoria el modelo le diria al usuario que no tiene nada guardado. Sin DB:
    la unica consulta que llega a correr es la procedural, contra una sesion vacia.
    """
    from app.llm.router import _FALLBACK_TEXT

    fake = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    embedder = _failing_embedder(error)
    session = _empty_session()

    with caplog.at_level(logging.WARNING, logger="app.llm.router"):
        resp = await route(
            ChatRequest(text=_USER_TEXT, mode=mode, session_id="sess-memoria"),
            session=session,
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=embedder,
            reranker=FakeReranker(),
        )

    # Solo la consulta procedural llega a la DB; las busquedas no corren sin su embedding.
    assert session.execute.await_count == 1
    assert resp == ChatResponse(
        text=_FALLBACK_TEXT,
        actions=[],
        session_id="sess-memoria",
        finish_reason="degraded",
        reasoning=None,
    )
    embedder.embed.assert_awaited_once()
    # El turno no sigue sin memoria: el modelo ni se llama.
    assert fake.complete_calls == []
    # Regla #4a: el log lleva solo el tipo del error, ni el texto del usuario ni el detail.
    assert f"route degrado al recuperar la memoria: {type(error).__name__}" in caplog.messages
    assert _USER_TEXT not in caplog.text
    assert str(error) not in caplog.text


@pytest.mark.asyncio
async def test_model_not_served_in_memory_retrieval_propagates() -> None:
    """Guarda: ``ModelNotServedError`` sigue propagando aunque salga de la memoria.

    Es misconfiguracion de deploy, no degradacion (nota (c) del modulo): la red que
    degrada la recuperacion de memoria no lo enmascara como turno degradado.
    """
    fake = FakeLlmClient(models=frozenset({"agente"}))

    with pytest.raises(ModelNotServedError):
        await route(
            ChatRequest(text="hola", mode=Mode.MEMORIA, session_id="sess-notserved"),
            session=_empty_session(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=_failing_embedder(ModelNotServedError("bge-m3")),
            reranker=FakeReranker(),
        )

    assert fake.complete_calls == []


@pytest.mark.asyncio
async def test_session_id_generated_when_none() -> None:
    """Si request.session_id is None, route genera un str(uuid4()) opaco."""
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="hola!", finish_reason="stop", model_name="org/chat"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id=None),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.session_id is not None
    # Es un UUID valido en formato str (opaco, pero bien formado).
    uuid.UUID(resp.session_id)
    assert resp.text == "hola!"
    assert resp.finish_reason == "stop"


@pytest.mark.asyncio
async def test_session_id_preserved_when_provided() -> None:
    """Si request.session_id viene, route lo respeta tal cual (opaco)."""
    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="ok", finish_reason="stop", model_name="org/chat"))

    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx
    try:
        resp = await route(
            ChatRequest(text="hola", mode=Mode.VIDA, session_id="no-soy-un-uuid"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.session_id == "no-soy-un-uuid"


# ===========================================================================
# INTEGRATION
# ===========================================================================


async def _seed_user(session: Any) -> Any:
    from app.models.user import User

    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _seed_session(session: Any, user: Any) -> Any:
    from app.models.session import ChatSession

    chat = ChatSession(user_id=user.id, mode=Mode.PRODUCTIVIDAD)
    session.add(chat)
    await session.flush()
    await session.refresh(chat)
    return chat


@pytest.mark.integration
async def test_integration_conversational_reads_memory_via_prompt(db_session: Any) -> None:
    """Modo conversacional (vida): el bloque de contexto de memoria se inyecta en el
    system prompt que llega a complete(); specs vacios; 1 vuelta; devuelve text.
    """
    from app.memory.procedural import ProceduralMemoryStore
    from app.schemas.memory import ProceduralMemoryUpsert

    user = await _seed_user(db_session)

    proc_store = ProceduralMemoryStore(db_session, user.id)
    await proc_store.upsert(ProceduralMemoryUpsert(key="pref.idioma", value={"idioma": "es"}))

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="Hola, todo bien?", finish_reason="stop", model_name="org/chat"))

    resp = await route(
        ChatRequest(text="como va?", mode=Mode.VIDA),
        session=db_session,
        user_id=user.id,
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.text == "Hola, todo bien?"
    assert resp.actions == []
    assert len(fake.complete_calls) == 1

    # specs vacios: el alias conversacional no ve tools.
    assert fake.complete_calls[0]["tools"] is None

    # El mensaje actual que llego al modelo abre con el bloque de contexto.
    messages = fake.complete_calls[0]["messages"]
    turn_msg = messages[-1]
    assert turn_msg.role == "user"
    assert "Contexto de memoria" in turn_msg.content
    assert "pref.idioma" in turn_msg.content

    # El modelo que se pide es el alias del modo.
    assert fake.complete_calls[0]["model"] == "conversacional"


@pytest.mark.integration
async def test_integration_agent_tool_loop_memory_search(db_session: Any) -> None:
    """Modo agente (productividad): tool loop con memory.search.

    Vuelta 1: tool_call memory.search; vuelta 2: stop con texto. actions poblado;
    alias 'agente' en complete_calls.

    M10 Ola 0: ``route()`` ya NO encola consolidacion (el enqueue se movio al
    endpoint, post-commit), asi que aca no hace falta parchear nada: el router
    no toca Redis. El encolado se cubre en los E2E de ``tests/api/``.
    """
    from app.memory.semantic import SemanticMemoryStore
    from app.schemas.memory import SemanticMemoryCreate

    user = await _seed_user(db_session)

    sem_store = SemanticMemoryStore(db_session, user.id, FakeEmbeddingClient(), FakeReranker())
    await sem_store.add(SemanticMemoryCreate(content="prefiere reuniones cortas"))

    fake = FakeLlmClient(models=frozenset({"agente"}))
    tc = ToolCall(id="tc-1", name="memory.search", arguments={"query": "reuniones"})
    fake.queue_result(
        _result(text="", finish_reason="tool_calls", tool_calls=[tc], model_name="org/agent")
    )
    fake.queue_result(
        _result(text="Programe la reunion corta.", finish_reason="stop", model_name="org/agent")
    )

    resp = await route(
        ChatRequest(text="agenda una reunion", mode=Mode.PRODUCTIVIDAD, session_id="s-prod"),
        session=db_session,
        user_id=user.id,
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.text == "Programe la reunion corta."
    assert resp.session_id == "s-prod"

    # actions poblado con la memory.search ejecutada.
    assert len(resp.actions) == 1
    action = resp.actions[0]
    assert action["id"] == "tc-1"
    assert action["name"] == "memory.search"
    assert action["arguments"] == {"query": "reuniones"}
    assert "results" in action["result"]
    # finish_reason del loop: stop (segunda vuelta)
    assert resp.finish_reason == "stop"

    # 2 vueltas al LLM.
    assert len(fake.complete_calls) == 2

    # El modelo que se pide es el alias del modo.
    assert fake.complete_calls[0]["model"] == "agente"

    # En la primera vuelta, el agente ve tools (specs no vacios: calendar/reminder/memory).
    first_tools = fake.complete_calls[0]["tools"]
    assert first_tools is not None
    tool_names = {t.name for t in first_tools}
    assert "memory.search" in tool_names


@pytest.mark.integration
async def test_integration_agent_alias_and_context(db_session: Any) -> None:
    """agente (productividad): el system prompt lleva el bloque de contexto con los
    hechos semanticos sembrados, y se pide el alias 'agente'.

    M10 Ola 0: ``route()`` ya NO encola consolidacion (movido al endpoint,
    post-commit), asi que este test no parchea nada: solo verifica el contexto de
    memoria inyectado.
    """
    from app.memory.semantic import SemanticMemoryStore
    from app.schemas.memory import SemanticMemoryCreate

    user = await _seed_user(db_session)

    sem_store = SemanticMemoryStore(db_session, user.id, FakeEmbeddingClient(), FakeReranker())
    await sem_store.add(SemanticMemoryCreate(content="trabaja en inteligencia artificial"))

    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="listo", finish_reason="stop", model_name="org/agent"))

    await route(
        ChatRequest(text="que sabes de mi?", mode=Mode.PRODUCTIVIDAD),
        session=db_session,
        user_id=user.id,
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    messages = fake.complete_calls[0]["messages"]
    turn_msg = messages[-1]
    assert "Contexto de memoria" in turn_msg.content
    assert "trabaja en inteligencia artificial" in turn_msg.content
    assert fake.complete_calls[0]["model"] == "agente"


@pytest.mark.integration
async def test_integration_overflow_returns_fallback(db_session: Any) -> None:
    """Overflow real (queue_error LlmContextOverflowError) -> ChatResponse con
    fallback, sin excepcion."""
    from app.llm.router import _FALLBACK_TEXT

    user = await _seed_user(db_session)

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_error(LlmContextOverflowError("contexto excedido"))

    resp = await route(
        ChatRequest(text="hola", mode=Mode.VIDA, session_id="s-overflow"),
        session=db_session,
        user_id=user.id,
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.text == _FALLBACK_TEXT
    assert resp.actions == []
    assert resp.session_id == "s-overflow"
    assert resp.finish_reason == "degraded"


@pytest.mark.integration
async def test_integration_user_no_memory_no_context_block(db_session: Any) -> None:
    """Usuario nuevo sin memorias: el system prompt NO lleva bloque de contexto
    (no hay 'Contexto de memoria'), pero el flujo responde igual."""
    user = await _seed_user(db_session)

    fake = FakeLlmClient(models=frozenset({"conversacional"}))
    fake.queue_result(_result(text="hola nuevo!", finish_reason="stop", model_name="org/chat"))

    resp = await route(
        ChatRequest(text="hola", mode=Mode.VIDA),
        session=db_session,
        user_id=user.id,
        llm_client=fake,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=_cfg(),
    )

    assert resp.text == "hola nuevo!"
    messages = fake.complete_calls[0]["messages"]
    assert "Contexto de memoria" not in messages[-1].content


# ===========================================================================
# UNIT: route() NO encola consolidacion (M10 Ola 0)
# ===========================================================================
#
# El enqueue de ``consolidate_turn`` se movio de ``route()`` al endpoint
# (``ChatService.run_turn`` en ``app.services.chat``), DESPUES del ``session.commit()``,
# para blindar a M10 contra un race enqueue-vs-commit cuando escriba FKs a
# ``sessions.id`` (decision M10 Ola 0). El router ya NO importa ``consolidate_turn``
# ni llama ``.delay()`` bajo NINGUN modo. La cobertura del encolado por modo
# (agente/memoria encolan, conversacional/estudio no) vive ahora en los E2E de
# ``tests/api/test_chat.py`` y ``tests/api/test_chat_stream.py``, que ejercitan la
# condicion real (``writes_memory`` + turno no-degradado) post-commit.


def test_router_module_no_longer_imports_consolidate_turn() -> None:
    """``route()`` ya no encola: el modulo router NO expone ``consolidate_turn``.

    Guardia contra una regresion del refactor M10 Ola 0 (+ Ola 2): si alguien
    re-introduce el enqueue en ``route()`` (re-importando ``consolidate_turn`` en el
    modulo del router LLM), este test falla. El binding canonico del enqueue es ahora
    ``app.services.chat.consolidate_turn`` (lo usa ``ChatService.run_turn``, sede unica).
    """
    from app.llm import router as router_mod
    from app.services import chat as chat_svc

    # El router LLM NO tiene binding a consolidate_turn (no lo importa).
    assert not hasattr(router_mod, "consolidate_turn"), (
        "route() no debe importar consolidate_turn: el enqueue vive en ChatService (M10 Ola 0)"
    )
    # El ChatService SI lo tiene: es la sede unica del enqueue post-commit.
    assert hasattr(chat_svc, "consolidate_turn"), (
        "el enqueue debe vivir en app.services.chat (sede unica, post-commit)"
    )


@pytest.mark.asyncio
async def test_route_does_not_enqueue_under_any_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    """Para cualquier modo (agente incluido), ``route()`` NO llama ``.delay()``.

    Se inyecta un ``consolidate_turn`` falso en el modulo router (atributo que
    el codigo refactorizado YA NO tiene): si ``route()`` lo llamara, ``delay``
    registraria la llamada. Como el refactor saco el enqueue, ``delay_calls``
    queda vacio para el agente (productividad, ``writes_memory=True``), que era el
    unico camino que antes encolaba.
    """
    from app.llm import router as router_mod
    from app.llm.context import MemoryContext
    from app.llm.tools.registry import default_registry

    delay_calls: list[dict[str, str]] = []

    class _FakeTask:
        def delay(self, **kwargs: str) -> None:
            delay_calls.append(dict(kwargs))

    # setattr (no monkeypatch.setattr con raising): el atributo ya no existe en
    # el modulo, asi que lo creamos como honeypot; route() NO debe tocarlo.
    monkeypatch.setattr(router_mod, "consolidate_turn", _FakeTask(), raising=False)

    empty_ctx = MemoryContext(
        semantic_store=None,
        episodic_store=None,
        procedural_store=None,
        _default_reg=default_registry(),
        _memory_reg=None,
    )
    original = router_mod.build_memory_context
    router_mod.build_memory_context = lambda **_kw: empty_ctx

    fake = FakeLlmClient(models=frozenset({"agente"}))
    fake.queue_result(_result(text="listo agente", finish_reason="stop", model_name="org/agent"))

    try:
        resp = await route(
            ChatRequest(text="hola agente", mode=Mode.PRODUCTIVIDAD, session_id="sess-agente"),
            session=MagicMock(),
            user_id=uuid.uuid4(),
            llm_client=fake,
            embedder=FakeEmbeddingClient(),
            reranker=FakeReranker(),
            config=_cfg(),
        )
    finally:
        router_mod.build_memory_context = original

    assert resp.text == "listo agente"
    assert delay_calls == [], "route() NO debe encolar consolidacion (movido al endpoint)"
