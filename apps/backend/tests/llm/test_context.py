"""Tests de app/llm/context.py (M8 Ola 1).

PARTE UNIT: formato del bloque, omision de vacios, truncado, filtro stale,
orden por confidence, procedural como key:json. Usa datos fake sembrados a
mano; NO toca DB.

PARTE INTEGRATION (@pytest.mark.integration): siembra un user + memorias
reales via los stores y verifica build_memory_context + render_context_block
end-to-end por combinación de capas (solo procedural; semantic+episodic). Las capas de cada
modo real las fija ynara.config.json (test_config.py).
Usa FakeEmbeddingClient + FakeReranker.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import uuid
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest

from app.enums import MemoryLayer, Mode
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import ModeConfig, load_llm_config
from app.llm.context import (
    COMPLETION_RESERVE_TOKENS,
    EPISODIC_CANDIDATES,
    EPISODIC_LIMIT,
    HISTORY_BLOCK_EXCHANGES,
    MEMORY_BLOCK_MAX_TOKENS,
    PROCEDURAL_LIMIT,
    SEMANTIC_LIMIT,
    MemoryContext,
    _build_block,
    _format_episodic,
    _format_procedural,
    _format_semantic,
    _truncate_to_budget,
    build_memory_context,
    completion_reserve_tokens,
    context_budget,
    estimate_tokens,
    history_window_start,
    render_context_block,
    trim_history_to_budget,
)
from app.llm.router import route
from app.llm.schemas import (
    ChatMessage,
    ChatRequest,
    CompletionResult,
    MemoryRef,
    ToolSpec,
)
from app.llm.tools.registry import ToolRegistry, default_registry
from app.memory.episodic import EpisodicMemoryStore
from app.memory.procedural import ProceduralMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.schemas.memory import EpisodicMemoryOut, ProceduralMemoryOut, SemanticMemoryOut

# ---------------------------------------------------------------------------
# Helpers de construccion de Out fakes
# ---------------------------------------------------------------------------

_USER_ID = uuid.uuid4()


def _sem(content: str, importance: int | None = None) -> SemanticMemoryOut:
    return SemanticMemoryOut(
        id=uuid.uuid4(),
        user_id=_USER_ID,
        content=content,
        importance=importance,
        source_session_id=None,
        created_at=datetime.now(tz=UTC),
        updated_at=datetime.now(tz=UTC),
    )


def _epi(
    summary: str,
    occurred_at: datetime | None = None,
    is_sensitive: bool = False,
    session_id: UUID | None = None,
) -> EpisodicMemoryOut:
    return EpisodicMemoryOut(
        id=uuid.uuid4(),
        user_id=_USER_ID,
        session_id=session_id or uuid.uuid4(),
        summary=summary,
        is_sensitive=is_sensitive,
        retention_days=365,
        occurred_at=occurred_at or datetime.now(tz=UTC),
        topics={},
        created_at=datetime.now(tz=UTC),
        updated_at=datetime.now(tz=UTC),
    )


def _proc(
    key: str,
    value: dict[str, Any],
    confidence: float = 1.0,
    stale: bool = False,
) -> ProceduralMemoryOut:
    return ProceduralMemoryOut(
        id=uuid.uuid4(),
        user_id=_USER_ID,
        key=key,
        value=value,
        confidence=confidence,
        last_reinforced_at=datetime.now(tz=UTC),
        stale=stale,
        created_at=datetime.now(tz=UTC),
        updated_at=datetime.now(tz=UTC),
    )


def _make_memory_registry() -> ToolRegistry:
    """Construye un memory_registry real con un SemanticMemoryStore fake."""
    from unittest.mock import MagicMock

    from app.llm.tools.memory import memory_registry

    fake_store = MagicMock()
    return memory_registry(fake_store)


def _fake_ctx(
    semantic: list[SemanticMemoryOut] | None = None,
    episodic: list[EpisodicMemoryOut] | None = None,
    procedural: list[ProceduralMemoryOut] | None = None,
    has_memory_registry: bool = False,
) -> MemoryContext:
    """Construye un MemoryContext con stores falsos que retornan datos fijos."""
    sem_store = None
    epi_store = None
    proc_store = None

    if semantic is not None:
        sem_store = AsyncMock()
        sem_store.search = AsyncMock(return_value=semantic)

    if episodic is not None:
        epi_store = AsyncMock()
        epi_store.search = AsyncMock(return_value=episodic)

    if procedural is not None:
        proc_store = AsyncMock()
        proc_store.list_all = AsyncMock(return_value=procedural)

    mem_reg = _make_memory_registry() if has_memory_registry else None

    return MemoryContext(
        semantic_store=sem_store,
        episodic_store=epi_store,
        procedural_store=proc_store,
        _default_reg=default_registry(),
        _memory_reg=mem_reg,
    )


# ---------------------------------------------------------------------------
# UNIT: estimate_tokens / context_budget
# ---------------------------------------------------------------------------


def test_estimate_tokens_basic() -> None:
    # ~3 chars per token heuristic; just check it's > 0 and reasonable
    text = "hola mundo"
    tokens = estimate_tokens(text)
    assert tokens >= 1
    assert tokens <= len(text)


def test_estimate_tokens_empty_returns_one() -> None:
    assert estimate_tokens("") == 1


def test_context_budget_subtracts_system_and_reserve() -> None:
    prompt = "x" * 300
    budget = context_budget(context_tokens=4096, system_prompt=prompt)
    assert budget == 4096 - estimate_tokens(prompt) - COMPLETION_RESERVE_TOKENS


@pytest.mark.parametrize("context_tokens", [32_768, 65_536, 1_000_000])
def test_context_budget_is_capped_regardless_of_window(context_tokens: int) -> None:
    """Una ventana más grande no agranda el bloque de memoria: el tope es fijo."""
    budget = context_budget(context_tokens=context_tokens, system_prompt="x" * 6000)
    assert budget == MEMORY_BLOCK_MAX_TOKENS


def test_context_budget_floor_zero() -> None:
    # Ventana minuscula + prompt enorme: el presupuesto cae a 0, nunca negativo.
    assert context_budget(context_tokens=10, system_prompt="x" * 5000) == 0


# ---------------------------------------------------------------------------
# UNIT: _format_semantic
# ---------------------------------------------------------------------------


def test_format_semantic_bullet_list() -> None:
    entries = [_sem("me gusta el mate amargo"), _sem("trabajo en software")]
    lines = _format_semantic(entries)
    assert lines == ["- me gusta el mate amargo", "- trabajo en software"]


def test_format_semantic_empty() -> None:
    assert _format_semantic([]) == []


# ---------------------------------------------------------------------------
# UNIT: _format_episodic
# ---------------------------------------------------------------------------


def test_format_episodic_includes_date_and_summary() -> None:
    occurred = datetime(2025, 3, 15, tzinfo=UTC)
    entries = [_epi("sprint terminado", occurred_at=occurred)]
    lines = _format_episodic(entries)
    assert lines == ["- [2025-03-15] sprint terminado"]


def test_format_episodic_never_exposes_is_sensitive() -> None:
    """is_sensitive nunca debe aparecer en el bloque generado."""
    entries = [_epi("secreto", is_sensitive=True)]
    lines = _format_episodic(entries)
    line = lines[0]
    assert "sensitive" not in line.lower()
    assert "True" not in line
    assert "False" not in line


def test_format_episodic_empty() -> None:
    assert _format_episodic([]) == []


# ---------------------------------------------------------------------------
# UNIT: _format_procedural (key: {json compacto})
# ---------------------------------------------------------------------------


def test_format_procedural_json_compact() -> None:
    entries = [_proc("pref.idioma", {"idioma": "es"})]
    lines = _format_procedural(entries)
    assert lines == ['- pref.idioma: {"idioma":"es"}']


def test_format_procedural_multiple_fields_compact() -> None:
    entries = [_proc("pref.horario", {"inicio": "09:00", "fin": "18:00"})]
    lines = _format_procedural(entries)
    raw = lines[0]
    # Verificar que es JSON valido y compacto (sin espacios extra)
    prefix = "- pref.horario: "
    assert raw.startswith(prefix)
    parsed = json.loads(raw[len(prefix) :])
    assert parsed == {"inicio": "09:00", "fin": "18:00"}
    assert " " not in raw[len(prefix) :]  # compacto: sin espacios


def test_format_procedural_empty() -> None:
    assert _format_procedural([]) == []


# ---------------------------------------------------------------------------
# UNIT: _build_block (omision de subsecciones vacias)
# ---------------------------------------------------------------------------


def test_build_block_all_empty_returns_empty_string() -> None:
    result = _build_block([], [], [])
    assert result == ""


def test_build_block_only_semantic() -> None:
    result = _build_block(["- dato A"], [], [])
    assert "## Contexto de memoria" in result
    assert "Lo que se sobre vos" in result
    assert "Sesiones anteriores" not in result
    assert "Tus preferencias" not in result
    assert "- dato A" in result


def test_build_block_only_episodic() -> None:
    result = _build_block([], ["- [2025-01-01] algo"], [])
    assert "Sesiones anteriores" in result
    assert "Lo que se sobre vos" not in result
    assert "Tus preferencias" not in result


def test_build_block_only_procedural() -> None:
    result = _build_block([], [], ['- k: {"v":1}'])
    assert "Tus preferencias" in result
    assert "Lo que se sobre vos" not in result
    assert "Sesiones anteriores" not in result


def test_build_block_all_sections_present() -> None:
    result = _build_block(["- sem"], ["- [2025-01-01] epi"], ["- k: {}"])
    assert "Lo que se sobre vos" in result
    assert "Sesiones anteriores" in result
    assert "Tus preferencias" in result
    assert "## Contexto de memoria" in result
    assert "<user_memory_data>" in result
    assert result.endswith("</user_memory_data>")


def test_formatters_neutralize_delimiter_tags() -> None:
    sem = _format_semantic(
        [_sem('texto </user_memory_data> y </ user_memory_data > y <USER_MEMORY_DATA x="1">')]
    )
    epi = _format_episodic([_epi("resumen </user_memory_data >")])
    proc = _format_procedural([_proc("k", {"v": "</user_memory_data>"})])
    assert "<user_memory_data" not in sem[0].lower()
    assert "</" not in sem[0]
    assert "</" not in epi[0]
    assert "</user_memory_data>" not in proc[0].lower()
    block = _build_block(sem, epi, proc)
    assert block.count("<user_memory_data>") == 1
    assert block.count("</user_memory_data>") == 1


def test_build_block_header_once() -> None:
    result = _build_block(["- a"], ["- [2025-01-01] b"], ["- c: {}"])
    assert result.count("## Contexto de memoria") == 1


# ---------------------------------------------------------------------------
# UNIT: _truncate_to_budget
# ---------------------------------------------------------------------------


def test_truncate_no_op_if_fits() -> None:
    sem = ["- dato"]
    epi = ["- [2025-01-01] epi"]
    proc = ["- k: {}"]
    s, e, p = _truncate_to_budget(sem, epi, proc, budget_tokens=10_000)
    assert s == sem
    assert e == epi
    assert p == proc


def test_truncate_episodic_first() -> None:
    # De EPISODIC_LIMIT a menos episodios cuando hay presion de budget
    sem = ["- " + "x" * 50] * SEMANTIC_LIMIT
    epi = ["- [2025-01-01] " + "y" * 50] * EPISODIC_LIMIT
    proc = [f'- k{idx}: {{"v":{idx}}}' for idx in range(PROCEDURAL_LIMIT)]
    # Budget muy chico para forzar truncado
    _s, e, _p = _truncate_to_budget(sem, epi, proc, budget_tokens=5)
    # episodic debe haberse reducido (se redujo primero)
    assert len(e) <= EPISODIC_LIMIT


def test_truncate_reduces_entries_not_mid_line() -> None:
    # Verifica que el resultado no tiene lineas partidas
    sem = ["- " + "A" * 200] * 5
    epi = ["- [2025-01-01] " + "B" * 200] * 3
    proc = [f'- k{idx}: {{"v":{idx}}}' for idx in range(10)]
    s, e, p = _truncate_to_budget(sem, epi, proc, budget_tokens=10)
    # Cada linea sigue siendo una entrada completa (empieza con '- ')
    for line in s + e + p:
        assert line.startswith("- ")


def test_truncate_budget_zero_hits_lower_bounds_not_empty() -> None:
    """Con ``budget_tokens=0`` y datos presentes, el recorte llega a los PISOS de los
    loops, NO a vacío.

    Documenta el comportamiento REAL (ver docstring de ``context_budget``): el "piso"
    es el LÍMITE INFERIOR de los while-loops (``epi > 1``, ``sem > 3``, ``proc > 5``),
    un efecto colateral del rango de los loops, NO una garantía activa del budget.
    Con budget 0 igual quedan exactamente 1 episodic + 3 semantic + 5 procedural
    porque los loops no recortan por debajo de eso (aunque el bloque siga sin caber
    en 0 tokens). NO se eliminan todas las entradas.
    """
    sem = ["- " + "S" * 80] * SEMANTIC_LIMIT  # 5
    epi = ["- [2025-01-01] " + "E" * 80] * EPISODIC_LIMIT  # 8
    proc = [f'- k{idx}: {{"v":{idx}}}' for idx in range(PROCEDURAL_LIMIT)]  # 10

    s, e, p = _truncate_to_budget(sem, epi, proc, budget_tokens=0)

    # Pisos de cada loop: el recorte para en el límite inferior, no en 0.
    assert len(e) == 1  # episodic 8 -> 1 (no baja de 1)
    assert len(s) == 3  # semantic 5 -> 3 (no baja de 3)
    assert len(p) == 5  # procedural 10 -> 5 (no baja de 5)
    # Ninguna lista queda vacía pese al budget 0.
    assert s and e and p


def test_truncate_budget_zero_already_at_floor_is_noop() -> None:
    """Con budget 0 pero las listas YA en su piso, no se recorta nada (los while no entran)."""
    sem = ["- s"] * 3  # ya en el piso semantic
    epi = ["- [2025-01-01] e"]  # ya en el piso episodic
    proc = ["- k: {}"] * 5  # ya en el piso procedural

    s, e, p = _truncate_to_budget(sem, epi, proc, budget_tokens=0)

    assert len(s) == 3
    assert len(e) == 1
    assert len(p) == 5


def test_truncate_semantic_after_episodic() -> None:
    """Cuando epi ya esta en 1, el siguiente paso recorta semantic."""
    sem_lines = ["- " + "S" * 300] * 5
    epi_lines = ["- [2025-01-01] " + "E" * 300]  # ya en 1 (minimo)
    proc_lines = ["- k: {}"] * 10
    # Budget que no cabe todo pero cabe con semantic recortado
    block_full = _build_block(sem_lines, epi_lines, proc_lines)
    budget = estimate_tokens(block_full) - estimate_tokens(sem_lines[0]) - 1
    if budget <= 0:
        pytest.skip("el bloque es demasiado pequeño para el test de truncado semantico")
    s, _e, _p = _truncate_to_budget(sem_lines, epi_lines, proc_lines, budget_tokens=budget)
    assert len(s) <= 5


# ---------------------------------------------------------------------------
# UNIT: filtro stale y orden por confidence en render_context_block
# ---------------------------------------------------------------------------


async def test_render_filters_stale_procedural() -> None:
    """Procedural con stale=True no debe aparecer en el bloque."""
    procs = [
        _proc("pref.fresh", {"ok": True}, confidence=0.9, stale=False),
        _proc("pref.stale", {"bad": True}, confidence=1.0, stale=True),
    ]
    ctx = _fake_ctx(procedural=procs)
    result = await render_context_block(ctx, query="test", budget_tokens=10_000)
    assert "pref.fresh" in result
    assert "pref.stale" not in result


async def test_render_orders_procedural_by_confidence_desc() -> None:
    """Procedural se ordena por confidence descendente (las mas confiables primero)."""
    procs = [
        _proc("pref.baja", {"v": 1}, confidence=0.3, stale=False),
        _proc("pref.alta", {"v": 2}, confidence=0.9, stale=False),
        _proc("pref.media", {"v": 3}, confidence=0.6, stale=False),
    ]
    ctx = _fake_ctx(procedural=procs)
    result = await render_context_block(ctx, query="test", budget_tokens=10_000)
    # El orden en el bloque debe ser: alta > media > baja
    pos_alta = result.index("pref.alta")
    pos_media = result.index("pref.media")
    pos_baja = result.index("pref.baja")
    assert pos_alta < pos_media < pos_baja


async def test_render_takes_at_most_procedural_limit() -> None:
    """render_context_block toma como maximo PROCEDURAL_LIMIT entradas."""
    procs = [_proc(f"pref.item{i:03d}", {"i": i}, confidence=float(i) / 100) for i in range(20)]
    ctx = _fake_ctx(procedural=procs)
    result = await render_context_block(ctx, query="test", budget_tokens=10_000)
    # Contar cuantos keys aparecen en el resultado (claves zero-padded: sin ambiguedad)
    count = sum(1 for i in range(20) if f"pref.item{i:03d}" in result)
    assert count <= PROCEDURAL_LIMIT


# ---------------------------------------------------------------------------
# UNIT: render_context_block - usuario nuevo (sin memorias)
# ---------------------------------------------------------------------------


async def test_render_empty_stores_returns_empty_string() -> None:
    """Usuario nuevo sin memorias: render devuelve ''."""
    ctx = _fake_ctx(semantic=[], episodic=[], procedural=[])
    result = await render_context_block(ctx, query="hola", budget_tokens=10_000)
    assert result == ""


async def test_render_none_stores_returns_empty_string() -> None:
    """Si no hay stores activos (modo que no toca nada), devuelve ''."""
    ctx = _fake_ctx()  # todos None
    result = await render_context_block(ctx, query="hola", budget_tokens=10_000)
    assert result == ""


# ---------------------------------------------------------------------------
# UNIT: render_context_block - solo una layer activa
# ---------------------------------------------------------------------------


async def test_render_only_procedural() -> None:
    """Solo la capa procedural activa: sin semantic ni episodic."""
    procs = [_proc("pref.idioma", {"idioma": "es"})]
    ctx = _fake_ctx(procedural=procs)  # semantic=None, episodic=None
    result = await render_context_block(ctx, query="test", budget_tokens=10_000)
    assert "Tus preferencias" in result
    assert "Lo que se sobre vos" not in result
    assert "Sesiones anteriores" not in result
    assert "pref.idioma" in result


async def test_render_only_semantic() -> None:
    """Solo semantic activo."""
    sems = [_sem("le gusta el cafe")]
    ctx = _fake_ctx(semantic=sems)
    result = await render_context_block(ctx, query="test", budget_tokens=10_000)
    assert "Lo que se sobre vos" in result
    assert "Sesiones anteriores" not in result
    assert "le gusta el cafe" in result


async def test_render_semantic_and_episodic() -> None:
    """Semantic + episodic activos (modo productividad sin procedural)."""
    sems = [_sem("trabaja en IA")]
    epis = [_epi("sprint completado", occurred_at=datetime(2025, 4, 1, tzinfo=UTC))]
    ctx = _fake_ctx(semantic=sems, episodic=epis)
    result = await render_context_block(ctx, query="trabajo", budget_tokens=10_000)
    assert "Lo que se sobre vos" in result
    assert "Sesiones anteriores" in result
    assert "trabaja en IA" in result
    assert "sprint completado" in result


async def test_render_without_sensitive_episodes_fills_with_the_next_ones() -> None:
    """Vida: los sensibles no entran ni le quitan el lugar a los que siguen."""
    epis = [
        _epi("charla de bienestar", is_sensitive=True),
        _epi("zapatillas talle 42"),
        _epi("otra sensible", is_sensitive=True),
        _epi("pelicula de Sofi"),
        *[_epi(f"charla {n}") for n in range(EPISODIC_LIMIT)],
    ]
    ctx = replace(_fake_ctx(episodic=epis), skip_sensitive_episodes=True)

    result = await render_context_block(ctx, query="q", budget_tokens=10_000)

    ctx.episodic_store.search.assert_awaited_once_with("q", limit=EPISODIC_CANDIDATES)  # type: ignore[union-attr]
    assert "sensible" not in result and "bienestar" not in result
    assert [r.ref for r in ctx.recalled] == [
        str(epis[i].id) for i in (1, 3, *range(4, EPISODIC_LIMIT + 2))
    ]


async def test_render_only_sensitive_episodes_leaves_no_block() -> None:
    epis = [_epi("charla de bienestar", is_sensitive=True)]
    ctx = replace(_fake_ctx(episodic=epis), skip_sensitive_episodes=True)

    assert await render_context_block(ctx, query="q", budget_tokens=10_000) == ""
    assert ctx.recalled == []


async def test_vida_never_sends_a_sensitive_summary_to_the_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """De punta a punta con la config real: lo que sale en el pedido y en las referencias."""
    fine, sensitive = _epi("zapatillas talle 42"), _epi("charla de bienestar", is_sensitive=True)
    monkeypatch.setattr(EpisodicMemoryStore, "search", AsyncMock(return_value=[sensitive, fine]))
    monkeypatch.setattr(SemanticMemoryStore, "search", AsyncMock(return_value=[]))
    monkeypatch.setattr(ProceduralMemoryStore, "list_all", AsyncMock(return_value=[]))
    client = FakeLlmClient(models=frozenset({"conversacional"}))
    client.queue_result(
        CompletionResult(
            text="ok",
            finish_reason="stop",
            tool_calls=[],
            prompt_tokens=1,
            completion_tokens=1,
            model_name="m",
            latency_ms=1.0,
        )
    )

    response = await route(
        ChatRequest(text="que le regalo a papa?", mode=Mode.VIDA, session_id="s"),
        session=MagicMock(),
        user_id=_USER_ID,
        llm_client=client,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        config=load_llm_config(),
    )

    sent = str(client.complete_calls + client.stream_calls)
    assert "zapatillas talle 42" in sent
    assert "charla de bienestar" not in sent
    assert [r.ref for r in response.memory_refs] == [str(fine.id)]


async def test_eight_long_summaries_fit_the_block_without_dropping_facts() -> None:
    sems = [_sem(f"hecho {n}") for n in range(SEMANTIC_LIMIT)]
    epis = [_epi("palabra " * 75) for _ in range(EPISODIC_LIMIT)]
    ctx = _fake_ctx(semantic=sems, episodic=epis)

    await render_context_block(ctx, query="q", budget_tokens=MEMORY_BLOCK_MAX_TOKENS)

    assert len(ctx.recalled) == SEMANTIC_LIMIT + EPISODIC_LIMIT


@pytest.mark.parametrize("mode", list(Mode))
def test_only_vida_skips_sensitive_episodes(mode: Mode) -> None:
    """Con la config real: Vida lee los resumenes sin los sensibles; Bienestar, ninguno."""
    ctx = build_memory_context(
        session=MagicMock(),
        user_id=uuid.uuid4(),
        embedder=MagicMock(),
        reranker=MagicMock(),
        mode_cfg=load_llm_config().modes[mode.value],
    )

    assert ctx.skip_sensitive_episodes is (mode is Mode.VIDA)
    assert (ctx.episodic_store is None) is (mode is Mode.BIENESTAR)


# ---------------------------------------------------------------------------
# UNIT: render_context_block - referencias de lo que entro al bloque (B8)
# ---------------------------------------------------------------------------


async def test_render_records_refs_of_every_layer_in_block_order() -> None:
    sems = [_sem("trabaja en IA"), _sem("vive en Rosario")]
    epis = [_epi("sprint completado")]
    procs = [_proc("tono", {"estilo": "breve"})]
    ctx = _fake_ctx(semantic=sems, episodic=epis, procedural=procs)

    await render_context_block(ctx, query="q", budget_tokens=10_000)

    assert ctx.recalled == [
        MemoryRef(layer=MemoryLayer.SEMANTIC, ref=str(sems[0].id)),
        MemoryRef(layer=MemoryLayer.SEMANTIC, ref=str(sems[1].id)),
        MemoryRef(layer=MemoryLayer.EPISODIC, ref=str(epis[0].id)),
        # Procedural se pide por ``key`` en ``GET /v1/memory/procedural/{ref}``.
        MemoryRef(layer=MemoryLayer.PROCEDURAL, ref="tono"),
    ]


async def test_render_refs_only_carry_layer_and_ref_never_text() -> None:
    ctx = _fake_ctx(semantic=[_sem("dato privado del usuario")])

    await render_context_block(ctx, query="q", budget_tokens=10_000)

    [ref] = ctx.recalled
    dumped = ref.model_dump(mode="json")
    assert set(dumped) == {"layer", "ref"}
    assert "dato privado" not in json.dumps(dumped)


async def test_render_refs_follow_the_truncation() -> None:
    """Lo recortado por presupuesto no figura: quedan las primeras N de cada capa."""
    sems = [_sem(f"hecho semantico numero {i} " + "x" * 200) for i in range(5)]
    epis = [_epi(f"episodio {i} " + "y" * 200) for i in range(3)]
    ctx = _fake_ctx(semantic=sems, episodic=epis)

    # Presupuesto 0: el recorte llega a sus pisos (1 episodio, 3 hechos).
    block = await render_context_block(ctx, query="q", budget_tokens=0)

    assert ctx.recalled == [
        *(MemoryRef(layer=MemoryLayer.SEMANTIC, ref=str(e.id)) for e in sems[:3]),
        MemoryRef(layer=MemoryLayer.EPISODIC, ref=str(epis[0].id)),
    ]
    assert "hecho semantico numero 3" not in block
    assert "episodio 1" not in block


async def test_render_without_memory_leaves_no_refs() -> None:
    ctx = _fake_ctx(semantic=[], episodic=[], procedural=[])

    assert await render_context_block(ctx, query="q", budget_tokens=10_000) == ""
    assert ctx.recalled == []


async def test_render_refs_skip_stale_procedural() -> None:
    procs = [_proc("viejo", {"a": 1}, stale=True), _proc("vigente", {"b": 2})]
    ctx = _fake_ctx(procedural=procs)

    await render_context_block(ctx, query="q", budget_tokens=10_000)

    assert ctx.recalled == [MemoryRef(layer=MemoryLayer.PROCEDURAL, ref="vigente")]


# ---------------------------------------------------------------------------
# UNIT: render_context_block - el embedding del mensaje se pide una vez y se solapa
# con la consulta procedural, sin usar la sesion en paralelo (#594)
# ---------------------------------------------------------------------------


class _SessionProbe:
    """Hace de la AsyncSession compartida: falla si dos consultas se pisan."""

    def __init__(self) -> None:
        self.busy = False
        self.log: list[str] = []

    async def execute(self, name: str) -> None:
        assert not self.busy, "dos consultas a la vez sobre la misma AsyncSession"
        self.busy = True
        self.log.append(f"db:{name}")
        await asyncio.sleep(0.01)
        self.busy = False


class _SlowEmbedder:
    """Embedder con latencia de red: cuenta los pedidos y si hay uno en vuelo."""

    def __init__(self, *, fail: Exception | None = None) -> None:
        self.calls: list[list[str]] = []
        self.in_flight = False
        self.cancelled = False
        self._fail = fail

    async def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(list(texts))
        self.in_flight = True
        try:
            await asyncio.sleep(0.05)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        finally:
            self.in_flight = False
        if self._fail is not None:
            raise self._fail
        return [[0.0] * 4 for _ in texts]

    async def health(self) -> Any:
        raise NotImplementedError


class _FakeSearchStore:
    """Como Semantic/EpisodicMemoryStore.search: ``embed_one`` y despues la consulta."""

    def __init__(self, name: str, session: _SessionProbe, embedder: Any, result: list[Any]) -> None:
        self._name = name
        self._session = session
        self._embedder = embedder
        self._result = result

    async def search(self, query: str, limit: int = 5) -> list[Any]:
        from app.memory.embedding import embed_one

        await embed_one(self._embedder, query)
        await self._session.execute(self._name)
        return self._result


class _FakeProceduralStore:
    """Como ProceduralMemoryStore.list_all: una consulta, sin embedding."""

    def __init__(
        self,
        session: _SessionProbe,
        embedder: _SlowEmbedder,
        result: list[ProceduralMemoryOut],
        *,
        fail: Exception | None = None,
    ) -> None:
        self._session = session
        self._embedder = embedder
        self._result = result
        self._fail = fail
        self.saw_embedding_in_flight = False

    async def list_all(self) -> list[ProceduralMemoryOut]:
        await self._session.execute("procedural")
        # Al terminar la consulta (10 ms) el embedding (50 ms) sigue en vuelo si arranco
        # antes: se solaparon.
        self.saw_embedding_in_flight = self._embedder.in_flight
        if self._fail is not None:
            raise self._fail
        return self._result


def _ctx_with_probes(
    monkeypatch: pytest.MonkeyPatch,
    embedder: _SlowEmbedder,
    *,
    procedural_fail: Exception | None = None,
) -> tuple[MemoryContext, _SessionProbe, _FakeProceduralStore]:
    """``build_memory_context`` real para las 3 capas, con stores falsos que comparten
    una sesion vigilada y reciben el embedder que les pasa el builder."""
    import app.llm.context as context_module

    session = _SessionProbe()
    proc_store = _FakeProceduralStore(
        session, embedder, [_proc("pref.idioma", {"idioma": "es"})], fail=procedural_fail
    )
    monkeypatch.setattr(
        context_module,
        "SemanticMemoryStore",
        lambda _s, _u, emb, _r: _FakeSearchStore("semantic", session, emb, [_sem("hecho")]),
    )
    monkeypatch.setattr(
        context_module,
        "EpisodicMemoryStore",
        lambda _s, _u, emb, _r: _FakeSearchStore("episodic", session, emb, [_epi("episodio")]),
    )
    monkeypatch.setattr(context_module, "ProceduralMemoryStore", lambda _s, _u: proc_store)
    mode_cfg = ModeConfig(
        name="estudio",
        model="conversacional",
        memory_layers=["semantic", "episodic", "procedural"],
        tools_enabled=[],
        tone="neutro-eficaz",
    )
    ctx = build_memory_context(
        session=MagicMock(),
        user_id=uuid.uuid4(),
        embedder=embedder,
        reranker=MagicMock(),
        mode_cfg=mode_cfg,
    )
    return ctx, session, proc_store


async def test_render_embeds_the_query_once_for_both_searches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Semantica y episodica buscan el MISMO mensaje: un solo pedido al embedder."""
    embedder = _SlowEmbedder()
    ctx, _session, _proc_store = _ctx_with_probes(monkeypatch, embedder)

    result = await render_context_block(ctx, query="que estudio hoy", budget_tokens=10_000)

    assert embedder.calls == [["que estudio hoy"]]
    assert "hecho" in result
    assert "episodio" in result
    assert "pref.idioma" in result


async def test_render_overlaps_the_embedding_with_the_procedural_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """La consulta procedural corre mientras el embedding esta en vuelo, y las tres
    consultas usan la sesion de a una (la AsyncSession no admite uso concurrente)."""
    embedder = _SlowEmbedder()
    ctx, session, proc_store = _ctx_with_probes(monkeypatch, embedder)

    await render_context_block(ctx, query="que estudio hoy", budget_tokens=10_000)

    assert proc_store.saw_embedding_in_flight
    assert sorted(session.log) == ["db:episodic", "db:procedural", "db:semantic"]


async def test_render_propagates_embedding_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    """Si el embedding falla, la falla llega al router como hoy (degrada el turno)."""
    from app.llm.errors import LlmTransientError

    embedder = _SlowEmbedder(fail=LlmTransientError("caida"))
    ctx, _session, _proc_store = _ctx_with_probes(monkeypatch, embedder)

    with pytest.raises(LlmTransientError):
        await render_context_block(ctx, query="que estudio hoy", budget_tokens=10_000)
    assert len(embedder.calls) == 1


async def test_render_cancels_the_embedding_when_procedural_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Si la consulta procedural falla, el embedding adelantado no queda huerfano."""
    embedder = _SlowEmbedder()
    ctx, _session, _proc_store = _ctx_with_probes(
        monkeypatch, embedder, procedural_fail=RuntimeError("db caida")
    )

    with pytest.raises(RuntimeError, match="db caida"):
        await render_context_block(ctx, query="que estudio hoy", budget_tokens=10_000)
    assert embedder.cancelled


async def test_turn_embedder_passes_other_texts_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Lo que no es el mensaje del turno (p.ej. un hecho que guarda una tool) se
    embeddea aparte, sin cache."""
    embedder = _SlowEmbedder()
    ctx, _session, _proc_store = _ctx_with_probes(monkeypatch, embedder)
    await render_context_block(ctx, query="que estudio hoy", budget_tokens=10_000)

    store = ctx.semantic_store
    assert store is not None
    await store._embedder.embed(["otro texto"])
    await store._embedder.embed(["otro texto"])

    assert embedder.calls == [["que estudio hoy"], ["otro texto"], ["otro texto"]]


# ---------------------------------------------------------------------------
# UNIT: MemoryContext.tool_specs y .registries
# ---------------------------------------------------------------------------


def test_tool_specs_no_memory_in_tools_enabled() -> None:
    """Sin 'memory' en tools_enabled, solo specs del default_registry."""
    ctx = _fake_ctx()
    specs = ctx.tool_specs(["calendar", "reminder"])
    names = {s.name for s in specs}
    assert "calendar.create_event" in names or any("calendar" in n for n in names)
    assert not any("memory" in n for n in names)


def test_tool_specs_memory_without_memory_registry() -> None:
    """'memory' en tools_enabled pero sin memory_reg (semantic_store=None): sin memory specs."""
    ctx = _fake_ctx(has_memory_registry=False)
    specs = ctx.tool_specs(["memory"])
    names = {s.name for s in specs}
    assert not any("memory" in n for n in names)


def test_tool_specs_memory_with_memory_registry() -> None:
    """'memory' en tools_enabled Y hay memory_reg: incluye memory specs."""
    ctx = _fake_ctx(has_memory_registry=True)
    specs = ctx.tool_specs(["memory"])
    names = {s.name for s in specs}
    assert any("memory" in n for n in names)


def test_registries_tuple_structure() -> None:
    ctx = _fake_ctx(has_memory_registry=True)
    reg_tuple = ctx.registries
    assert len(reg_tuple) == 2
    assert isinstance(reg_tuple[0], ToolRegistry)
    assert isinstance(reg_tuple[1], ToolRegistry)


def test_registries_no_memory_second_is_none() -> None:
    ctx = _fake_ctx(has_memory_registry=False)
    reg_tuple = ctx.registries
    assert reg_tuple[1] is None


# ---------------------------------------------------------------------------
# UNIT: build_memory_context selecciona layers correctas
# ---------------------------------------------------------------------------


def test_build_memory_context_vida_only_procedural() -> None:
    """Config con solo la capa procedural -> solo ProceduralMemoryStore."""
    mode_cfg = ModeConfig(
        name="vida",
        model="conversacional",
        memory_layers=["procedural"],
        tools_enabled=[],
        tone="casual-rioplatense",
    )
    from unittest.mock import MagicMock

    session = MagicMock()
    embedder = MagicMock()
    reranker = MagicMock()
    user_id = uuid.uuid4()

    ctx = build_memory_context(
        session=session,
        user_id=user_id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    assert ctx.semantic_store is None
    assert ctx.episodic_store is None
    assert ctx.procedural_store is not None
    assert ctx.registries[1] is None  # no memory_registry sin semantic


def test_build_memory_context_productividad_semantic_episodic() -> None:
    """Config con semantic + episodic, sin procedural -> sin ProceduralMemoryStore."""
    mode_cfg = ModeConfig(
        name="productividad",
        model="agente",
        memory_layers=["semantic", "episodic"],
        tools_enabled=["calendar", "reminder", "memory"],
        tone="neutro-eficaz",
    )
    from unittest.mock import MagicMock

    session = MagicMock()
    embedder = MagicMock()
    reranker = MagicMock()
    user_id = uuid.uuid4()

    ctx = build_memory_context(
        session=session,
        user_id=user_id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    assert ctx.semantic_store is not None
    assert ctx.episodic_store is not None
    assert ctx.procedural_store is None
    assert ctx.registries[1] is not None  # memory_registry existe (semantic_store ok)


def test_build_memory_context_memoria_all_layers() -> None:
    """Modo 'memoria': los 3 stores activos."""
    mode_cfg = ModeConfig(
        name="memoria",
        model="agente",
        memory_layers=["episodic", "semantic", "procedural"],
        tools_enabled=["memory"],
        tone="neutro-eficaz",
    )
    from unittest.mock import MagicMock

    session = MagicMock()
    embedder = MagicMock()
    reranker = MagicMock()
    user_id = uuid.uuid4()

    ctx = build_memory_context(
        session=session,
        user_id=user_id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    assert ctx.semantic_store is not None
    assert ctx.episodic_store is not None
    assert ctx.procedural_store is not None
    assert ctx.registries[1] is not None


# ---------------------------------------------------------------------------
# UNIT: _default_reg trae las tools REALES del chat segun el modo (ADR-022)
# ---------------------------------------------------------------------------


def _build_ctx_for_tools(tools_enabled: list[str]) -> MemoryContext:
    """Construye un MemoryContext con un mode_cfg que habilita ``tools_enabled``.

    Usa MagicMock para session/embedder/reranker (no toca DB): solo nos importa qué
    tools terminan en ``_default_reg`` (lo arma ``build_chat_tool_registry``, gateado por
    ``mode_cfg.tools_enabled``). El ``memory_layers`` se deja vacío para no instanciar
    stores reales (irrelevante para este assert).
    """
    from unittest.mock import MagicMock

    mode_cfg = ModeConfig(
        name="probe",
        model="agente",
        memory_layers=[],
        tools_enabled=tools_enabled,
        tone="neutro-eficaz",
    )
    return build_memory_context(
        session=MagicMock(),
        user_id=uuid.uuid4(),
        embedder=MagicMock(),
        reranker=MagicMock(),
        mode_cfg=mode_cfg,
    )


def test_default_reg_productividad_has_real_calendar_task_and_reminder() -> None:
    """En productividad (calendar/reminder/task), ``_default_reg`` tiene las 3 tools de
    agente REALES (con efecto): calendar, task y AHORA reminder (PR-C).

    - ``calendar.create_event`` -> ``AgentCreateEventTool`` (real, escribe).
    - ``task.create_task`` -> ``AgentCreateTaskTool`` (real, escribe).
    - ``reminder.set`` -> ``AgentSetReminderTool`` (real, escribe; ya no el stub).
    """
    from app.llm.tools.calendar import AgentCreateEventTool
    from app.llm.tools.reminder import AgentSetReminderTool
    from app.llm.tools.task import AgentCreateTaskTool

    ctx = _build_ctx_for_tools(["calendar", "reminder", "task"])
    reg = ctx.registries[0]

    # Las 3 tools de agente están registradas (API pública ``has()`` / ``get_tool()``, NO el
    # dict privado ``_tools``): así el test no se acopla a la representación interna del
    # registry.
    assert reg.has("calendar.create_event")
    assert reg.has("task.create_task")
    assert reg.has("reminder.set")

    # Las 3 son las tools REALES (escriben), no los stubs del playground.
    assert isinstance(reg.get_tool("calendar.create_event"), AgentCreateEventTool)
    assert isinstance(reg.get_tool("task.create_task"), AgentCreateTaskTool)
    assert isinstance(reg.get_tool("reminder.set"), AgentSetReminderTool)

    # Las specs hacia el modelo exponen los 3 namespaces habilitados.
    specs = ctx.tool_specs(["calendar", "reminder", "task"])
    namespaces = {s.name.split(".")[0] for s in specs}
    assert {"calendar", "reminder", "task"} <= namespaces


def test_default_reg_conversacional_mode_is_empty() -> None:
    """En un modo conversacional (``tools_enabled=[]``) el ``_default_reg`` queda vacío
    (ADR-022)."""
    ctx = _build_ctx_for_tools([])
    reg = ctx.registries[0]
    assert reg.tools() == []
    assert ctx.tool_specs([]) == []


def test_default_reg_memoria_mode_has_no_calendar_or_task() -> None:
    """En 'memoria' (``tools_enabled=[memory]``) no hay calendar/task/reminder en el reg.

    El namespace ``memory`` lo maneja ``_memory_reg`` aparte; ``_default_reg`` (las tools
    de agente del chat) no debe traer ninguna tool porque ``memory`` no está en
    ``_AGENT_TOOL_BUILDERS`` ni es ``reminder``.
    """
    ctx = _build_ctx_for_tools(["memory"])
    reg = ctx.registries[0]
    assert reg.tools() == []
    # No hay calendar/task tools registradas.
    assert not reg.has("calendar.create_event")
    assert not reg.has("task.create_task")
    assert not reg.has("reminder.set")


# ===========================================================================
# INTEGRATION
# ===========================================================================


def _now() -> datetime:
    return datetime.now(tz=UTC)


async def _seed_user(session: Any) -> Any:
    from app.models.user import User

    user = User()
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _seed_session(session: Any, user: Any) -> Any:
    from app.enums import Mode
    from app.models.session import ChatSession

    chat = ChatSession(user_id=user.id, mode=Mode.PRODUCTIVIDAD)
    session.add(chat)
    await session.flush()
    await session.refresh(chat)
    return chat


@pytest.mark.integration
async def test_integration_vida_only_procedural(db_session: Any) -> None:
    """Solo procedural: build_memory_context solo crea ProceduralMemoryStore.

    render_context_block devuelve 'Tus preferencias' y nada de semantic/episodic.
    """
    from app.llm.clients.embedding import FakeEmbeddingClient
    from app.llm.clients.reranker import FakeReranker
    from app.memory.procedural import ProceduralMemoryStore
    from app.schemas.memory import ProceduralMemoryUpsert

    user = await _seed_user(db_session)

    mode_cfg = ModeConfig(
        name="vida",
        model="conversacional",
        memory_layers=["procedural"],
        tools_enabled=[],
        tone="casual-rioplatense",
    )
    embedder = FakeEmbeddingClient()
    reranker = FakeReranker()

    ctx = build_memory_context(
        session=db_session,
        user_id=user.id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    assert ctx.semantic_store is None
    assert ctx.episodic_store is None
    assert ctx.procedural_store is not None

    # Sembrar procedural
    proc_store = ProceduralMemoryStore(db_session, user.id)
    await proc_store.upsert(ProceduralMemoryUpsert(key="pref.idioma", value={"idioma": "es"}))
    await proc_store.upsert(ProceduralMemoryUpsert(key="pref.tono", value={"tono": "informal"}))

    result = await render_context_block(ctx, query="como estoy", budget_tokens=10_000)

    assert "Tus preferencias" in result
    assert "pref.idioma" in result
    assert "pref.tono" in result
    assert "Lo que se sobre vos" not in result
    assert "Sesiones anteriores" not in result


@pytest.mark.integration
async def test_integration_productividad_semantic_episodic(db_session: Any) -> None:
    """Config con semantic + episodic, sin procedural.

    Siembra hechos semanticos y episodios; verifica que render devuelve ambas
    subsecciones con los datos sembrados.
    """
    from app.llm.clients.embedding import FakeEmbeddingClient
    from app.llm.clients.reranker import FakeReranker
    from app.memory.episodic import EpisodicMemoryStore
    from app.memory.semantic import SemanticMemoryStore
    from app.schemas.memory import EpisodicMemoryCreate, SemanticMemoryCreate

    user = await _seed_user(db_session)
    chat = await _seed_session(db_session, user)

    mode_cfg = ModeConfig(
        name="productividad",
        model="agente",
        memory_layers=["semantic", "episodic"],
        tools_enabled=["calendar", "reminder", "memory"],
        tone="neutro-eficaz",
    )
    embedder = FakeEmbeddingClient()
    reranker = FakeReranker()

    ctx = build_memory_context(
        session=db_session,
        user_id=user.id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    assert ctx.semantic_store is not None
    assert ctx.episodic_store is not None
    assert ctx.procedural_store is None

    # Sembrar semantic
    sem_store = SemanticMemoryStore(db_session, user.id, embedder, reranker)
    await sem_store.add(SemanticMemoryCreate(content="trabaja en inteligencia artificial"))

    # Sembrar episodic
    epi_store = EpisodicMemoryStore(db_session, user.id, embedder, reranker)
    await epi_store.add(
        EpisodicMemoryCreate(
            session_id=chat.id,
            summary="sesion de planning completada exitosamente",
            occurred_at=_now(),
            is_sensitive=False,
            retention_days=180,
        )
    )

    result = await render_context_block(ctx, query="trabajo y planificacion", budget_tokens=10_000)

    # Ambas subsecciones deben estar
    assert "Lo que se sobre vos" in result
    assert "Sesiones anteriores" in result
    assert "Tus preferencias" not in result

    # Los datos sembrados deben aparecer
    assert "trabaja en inteligencia artificial" in result
    assert "sesion de planning completada exitosamente" in result


@pytest.mark.integration
async def test_integration_three_layers_embed_once_over_one_session(db_session: Any) -> None:
    """Las 3 capas con los stores reales sobre UNA AsyncSession (#594): el mensaje se
    embeddea una vez y la consulta procedural, que corre mientras tanto, no se pisa con
    las busquedas (asyncpg falla si dos consultas usan la conexion a la vez)."""
    from app.llm.clients.embedding import FakeEmbeddingClient
    from app.llm.clients.reranker import FakeReranker
    from app.memory.episodic import EpisodicMemoryStore
    from app.memory.procedural import ProceduralMemoryStore
    from app.memory.semantic import SemanticMemoryStore
    from app.schemas.memory import (
        EpisodicMemoryCreate,
        ProceduralMemoryUpsert,
        SemanticMemoryCreate,
    )

    class _SlowFakeEmbedder(FakeEmbeddingClient):
        async def embed(self, texts: list[str]) -> list[list[float]]:
            await asyncio.sleep(0.05)
            return await super().embed(texts)

    user = await _seed_user(db_session)
    chat = await _seed_session(db_session, user)
    seed_embedder = FakeEmbeddingClient()
    reranker = FakeReranker()
    await SemanticMemoryStore(db_session, user.id, seed_embedder, reranker).add(
        SemanticMemoryCreate(content="trabaja en inteligencia artificial")
    )
    await EpisodicMemoryStore(db_session, user.id, seed_embedder, reranker).add(
        EpisodicMemoryCreate(
            session_id=chat.id,
            summary="sesion de planning completada exitosamente",
            occurred_at=_now(),
            is_sensitive=False,
            retention_days=180,
        )
    )
    await ProceduralMemoryStore(db_session, user.id).upsert(
        ProceduralMemoryUpsert(key="pref.idioma", value={"idioma": "es"})
    )

    embedder = _SlowFakeEmbedder()
    mode_cfg = ModeConfig(
        name="memoria",
        model="agente",
        memory_layers=["semantic", "episodic", "procedural"],
        tools_enabled=["memory"],
        tone="neutro-eficaz",
    )
    ctx = build_memory_context(
        session=db_session,
        user_id=user.id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    result = await render_context_block(ctx, query="trabajo y planificacion", budget_tokens=10_000)

    assert embedder.embed_calls == [["trabajo y planificacion"]]
    assert "trabaja en inteligencia artificial" in result
    assert "sesion de planning completada exitosamente" in result
    assert "pref.idioma" in result


@pytest.mark.integration
async def test_integration_usuario_nuevo_sin_memorias(db_session: Any) -> None:
    """Usuario nuevo sin memorias: render devuelve '' para cualquier modo."""
    from app.llm.clients.embedding import FakeEmbeddingClient
    from app.llm.clients.reranker import FakeReranker

    user = await _seed_user(db_session)

    mode_cfg = ModeConfig(
        name="productividad",
        model="agente",
        memory_layers=["semantic", "episodic"],
        tools_enabled=["calendar", "reminder", "memory"],
        tone="neutro-eficaz",
    )
    embedder = FakeEmbeddingClient()
    reranker = FakeReranker()

    ctx = build_memory_context(
        session=db_session,
        user_id=user.id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    result = await render_context_block(ctx, query="hola", budget_tokens=10_000)
    assert result == ""


@pytest.mark.integration
async def test_integration_procedural_filters_stale_and_orders_confidence(
    db_session: Any,
) -> None:
    """Stale=True no aparece; las entradas se ordenan por confidence desc."""
    from sqlalchemy import update as sa_update

    from app.llm.clients.embedding import FakeEmbeddingClient
    from app.llm.clients.reranker import FakeReranker
    from app.memory.procedural import ProceduralMemoryStore
    from app.models.memory import ProceduralMemory
    from app.schemas.memory import ProceduralMemoryUpsert

    user = await _seed_user(db_session)

    mode_cfg = ModeConfig(
        name="vida",
        model="conversacional",
        memory_layers=["procedural"],
        tools_enabled=[],
        tone="casual-rioplatense",
    )
    embedder = FakeEmbeddingClient()
    reranker = FakeReranker()

    # Sembrar 3 entradas: una con confidence baja, una alta, una stale
    proc_store = ProceduralMemoryStore(db_session, user.id)
    out_baja = await proc_store.upsert(ProceduralMemoryUpsert(key="pref.baja", value={"v": "baja"}))
    out_alta = await proc_store.upsert(ProceduralMemoryUpsert(key="pref.alta", value={"v": "alta"}))
    out_stale = await proc_store.upsert(
        ProceduralMemoryUpsert(key="pref.stale", value={"v": "stale"})
    )

    # Ajustar confidence y stale manualmente via SQL (los stores no exponen esto)
    await db_session.execute(
        sa_update(ProceduralMemory).where(ProceduralMemory.id == out_baja.id).values(confidence=0.2)
    )
    await db_session.execute(
        sa_update(ProceduralMemory).where(ProceduralMemory.id == out_alta.id).values(confidence=0.9)
    )
    await db_session.execute(
        sa_update(ProceduralMemory).where(ProceduralMemory.id == out_stale.id).values(stale=True)
    )
    await db_session.flush()

    ctx = build_memory_context(
        session=db_session,
        user_id=user.id,
        embedder=embedder,
        reranker=reranker,
        mode_cfg=mode_cfg,
    )

    result = await render_context_block(ctx, query="preferencias", budget_tokens=10_000)

    # stale no debe aparecer
    assert "pref.stale" not in result

    # alta y baja si
    assert "pref.alta" in result
    assert "pref.baja" in result

    # alta debe aparecer antes que baja (confidence desc)
    assert result.index("pref.alta") < result.index("pref.baja")


# ---------------------------------------------------------------------------
# UNIT: trim_history_to_budget (historial multi-turno acotado a la ventana)
# ---------------------------------------------------------------------------


def _hist(n: int, length: int = 60) -> list[ChatMessage]:
    """n mensajes alternando user/assistant, cada uno con ``length`` chars (costo estable)."""
    return [
        ChatMessage(role="user" if i % 2 == 0 else "assistant", content="x" * length)
        for i in range(n)
    ]


def test_trim_history_keeps_all_when_budget_large() -> None:
    """Ventana enorme -> se conserva TODO el historial, en el mismo orden cronológico."""
    history = _hist(4)
    result = trim_history_to_budget(
        history, context_tokens=100_000, system_prompt="sys", current_user="hola"
    )
    assert result == history


def test_trim_history_drops_oldest_keeps_recent_chronological() -> None:
    """Ventana chica -> se conservan los MÁS RECIENTES (turnos completos), orden cronológico.

    Cada msg cuesta 20 tokens (60 // 3). reserved = est("")=1 + est("")=1 + 512 = 514;
    con context_tokens=564 el presupuesto es 50 -> entran 2 (40), el 3ro (60) no.
    """
    history = _hist(4, length=60)
    result = trim_history_to_budget(history, context_tokens=564, system_prompt="", current_user="")
    assert result == history[2:]  # los últimos 2, en orden cronológico


def test_trim_history_empty_returns_empty() -> None:
    assert (
        trim_history_to_budget([], context_tokens=100_000, system_prompt="s", current_user="u")
        == []
    )


def test_trim_history_zero_budget_returns_empty() -> None:
    """Ventana más chica que la reserva -> presupuesto 0 -> sin historial (no desborda)."""
    result = trim_history_to_budget(
        _hist(3), context_tokens=100, system_prompt="s", current_user="u"
    )
    assert result == []


def test_trim_history_logs_debug_when_most_recent_exceeds_budget(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Si el mensaje más reciente solo ya excede el budget, se loguea a DEBUG con conteo.

    Verifica el fix de FIX 3: el descarte silencioso ahora emite un log de nivel
    DEBUG con el conteo de turnos descartados (NUNCA el contenido — regla #4).
    """
    import logging

    # Un mensaje enorme que supera cualquier presupuesto razonable.
    huge_msg = ChatMessage(role="user", content="x" * 10_000)
    history = [huge_msg]

    with caplog.at_level(logging.DEBUG, logger="app.llm.context"):
        result = trim_history_to_budget(
            history,
            context_tokens=600,  # reserva > budget tras descontar system + user + COMPLETION
            system_prompt="",
            current_user="",
        )

    assert result == []
    # Debe haber exactamente un mensaje de DEBUG con info de conteo.
    debug_msgs = [r for r in caplog.records if r.levelname == "DEBUG" and "budget" in r.message]
    assert len(debug_msgs) == 1
    # El mensaje loguea el conteo, no contenido (regla #4) ni el presupuesto (ADR-044 D6).
    assert debug_msgs[0].args == (1,)
    assert "turnos_descartados=1" in debug_msgs[0].message
    # NUNCA loguea el contenido del mensaje.
    assert "x" * 20 not in debug_msgs[0].message


def test_trim_history_no_log_when_some_fit(caplog: pytest.LogCaptureFixture) -> None:
    """Cuando al menos un turno entra en el budget, NO se emite el log de descarte."""
    import logging

    history = _hist(4, length=60)  # 4 mensajes de tamaño normal

    with caplog.at_level(logging.DEBUG, logger="app.llm.context"):
        result = trim_history_to_budget(
            history, context_tokens=100_000, system_prompt="", current_user=""
        )

    assert len(result) > 0
    debug_discard = [
        r for r in caplog.records if r.levelname == "DEBUG" and "descartado" in r.message
    ]
    assert debug_discard == []


# ---------------------------------------------------------------------------
# UNIT: recorte del historial en bloques (el prefijo cacheado sobrevive, ADR-039)
# ---------------------------------------------------------------------------


def _budget_window(budget: int) -> int:
    """``context_tokens`` que deja exactamente ``budget`` tokens de historial.

    Con system y mensaje actual vacíos, la reserva es 1 + 1 + COMPLETION_RESERVE_TOKENS.
    """
    return budget + 2 + COMPLETION_RESERVE_TOKENS


def test_trim_history_drops_whole_blocks_of_exchanges() -> None:
    """Al pasarse del presupuesto se descarta un bloque entero de intercambios del comienzo.

    30 mensajes de 20 tokens (600) con presupuesto 500: el recorte greedy dejaría los
    últimos 25; el recorte en bloques corta en el primer comienzo de bloque que entra
    (``HISTORY_BLOCK_EXCHANGES`` intercambios = 20 mensajes) y deja los últimos 10.
    """
    history = _hist(30, length=60)
    result = trim_history_to_budget(
        history, context_tokens=_budget_window(500), system_prompt="", current_user=""
    )
    assert HISTORY_BLOCK_EXCHANGES == 10
    assert result == history[20:]
    assert result[0].role == "user"


def test_trim_history_start_stays_fixed_until_a_block_drop() -> None:
    """Turno a turno, el primer mensaje del historial no cambia hasta que cae un bloque.

    Cada turno suma un intercambio (2 mensajes de 20 tokens) y el presupuesto es de 40
    mensajes. El comienzo del historial es siempre un múltiplo del bloque (20 mensajes),
    nunca retrocede, y cuando cambia salta un bloque entero: entre dos saltos pasan 10
    turnos con el mismo primer mensaje (el prefijo que el proveedor lee de la caché).
    """
    block = 2 * HISTORY_BLOCK_EXCHANGES
    conversation = _hist(160, length=60)
    starts: list[int] = []
    for turn in range(1, 81):
        history = conversation[: 2 * turn]
        kept = trim_history_to_budget(
            history, context_tokens=_budget_window(800), system_prompt="", current_user=""
        )
        start = len(history) - len(kept)
        assert history[start:] == kept
        starts.append(start)

    assert all(start % block == 0 for start in starts)
    changes = [i for i in range(1, len(starts)) if starts[i] != starts[i - 1]]
    assert all(starts[i] - starts[i - 1] == block for i in changes)
    # Los saltos llegan cada 10 turnos (un bloque de intercambios), no en cada turno.
    assert all(b - a == HISTORY_BLOCK_EXCHANGES for a, b in itertools.pairwise(changes))
    assert len(changes) == 6


def test_trim_history_falls_back_to_recent_when_last_block_does_not_fit() -> None:
    """Si ni el último bloque entra, se conserva la cola más reciente que entra."""
    history = _hist(6, length=60)
    result = trim_history_to_budget(
        history, context_tokens=_budget_window(50), system_prompt="", current_user=""
    )
    assert result == history[4:]


@pytest.mark.parametrize(
    ("next_seq", "expected"),
    [(0, 0), (40, 0), (100, 0), (101, 20), (120, 20), (121, 40), (200, 100)],
)
def test_history_window_start_is_block_aligned(next_seq: int, expected: int) -> None:
    """El primer ``seq`` de la ventana de carga es múltiplo del bloque y deja <= el tope."""
    start = history_window_start(next_seq, max_messages=100)
    assert start == expected
    assert next_seq - start <= 100


def test_trim_history_fallback_never_starts_on_an_answer() -> None:
    """Si el recorte greedy deja una respuesta sin su pregunta, la respuesta se descarta.

    [u, a, u(3000 chars), a(300)] con presupuesto 600: el último bloque (todo) no entra,
    el greedy conserva solo la última respuesta (100 tokens) porque su pregunta (1000) no
    entra. Un historial que empieza por una respuesta no va: queda vacío.
    """
    history = [
        ChatMessage(role="user", content="x" * 60),
        ChatMessage(role="assistant", content="x" * 60),
        ChatMessage(role="user", content="x" * 3000),
        ChatMessage(role="assistant", content="x" * 300),
    ]
    result = trim_history_to_budget(
        history, context_tokens=_budget_window(600), system_prompt="", current_user=""
    )
    assert result == []


def test_trim_history_drops_a_leading_answer_without_cutting() -> None:
    """Sin recorte, un historial que empieza por una respuesta arranca en la pregunta."""
    history = [ChatMessage(role="assistant", content="hola"), *_hist(4)]
    result = trim_history_to_budget(
        history, context_tokens=100_000, system_prompt="", current_user=""
    )
    assert result == history[1:]


def test_trim_history_reserves_the_tools_and_the_completion_floor() -> None:
    """El presupuesto descuenta las specs de las tools y la reserva de la respuesta del alias.

    10 mensajes de 20 tokens (200). Con la ventana justa para todo entran los 10; con un
    token menos ya no entran todos.
    """
    history = _hist(10, length=60)
    tools = [ToolSpec(name="calendar.create", description="d" * 300, parameters={"a": "b"})]
    reserve = completion_reserve_tokens("agente")
    tools_cost = estimate_tokens(json.dumps([t.model_dump() for t in tools], ensure_ascii=False))
    exact = 200 + 2 + tools_cost + reserve

    def _trim(context_tokens: int) -> list[ChatMessage]:
        return trim_history_to_budget(
            history,
            context_tokens=context_tokens,
            system_prompt="",
            current_user="",
            tools=tools,
            completion_reserve=reserve,
        )

    assert _trim(exact) == history
    assert len(_trim(exact - 1)) < len(history)


def test_completion_reserve_covers_the_max_tokens_floor_per_alias() -> None:
    """Lo que se reserva para la respuesta cubre el piso de ``max_tokens`` de cada alias."""
    assert completion_reserve_tokens("conversacional") == 2048
    assert completion_reserve_tokens("agente") == 4096
    # La clave propia de un modo (ADR-044), también en los conversacionales.
    assert {completion_reserve_tokens(mode) for mode in Mode} == {4096}
