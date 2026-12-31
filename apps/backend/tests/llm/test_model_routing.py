"""Un modelo propio por modo o tarea interna (ADR-044), hasta el pedido HTTP.

Corre ``route``, el clasificador, la consolidación y ``agent_pass`` con los clientes que
arma la factory y un transporte falso: lo que se mira es el body que sale, sin red.

- Sin claves opcionales, los pedidos usan el alias del modo, hable o no de salud.
- Con claves, un modo usa su modelo solo si el clasificador marcó el mensaje como común y ni
  el mensaje ni los recuerdos hablan de salud. Si no, manda byte a byte lo mismo que mandaría
  sin ellas.
- La clave se elige una vez por turno, y un proveedor que no la declara sigue de respaldo.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.constants import MODE_MODEL_KEYS, MODEL_KEY_CLASSIFIER, MODEL_KEY_CONSOLIDATION
from app.enums import Mode
from app.llm import router as router_mod
from app.llm import tool_loop
from app.llm.clients import factory
from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.reranker import FakeReranker
from app.llm.clients.resilient import ResilientClient
from app.llm.config import load_llm_config
from app.llm.context import MemoryContext, _build_block, render_context_block
from app.llm.errors import LlmAuthError, LlmUnavailableError
from app.llm.memory_engine import AgentMemoryEngine
from app.llm.mode_classifier import classify_mode
from app.llm.router import route
from app.llm.schemas import ChatMessage, ChatRequest, ChatResponse, CompletionChunk
from app.llm.tools.registry import ToolRegistry
from app.llm.turn_events import TurnEvents
from app.schemas.memory import EpisodicMemoryOut
from app.workflows import agent_pass
from tests.memory_control import control_ok

_NOW = datetime(2026, 12, 30, 10, 30, tzinfo=ZoneInfo("America/Argentina/Buenos_Aires"))
_PLAIN = "¿Me contás algo lindo?"
_HEALTH = "¿Puedo tomar ibuprofeno con el estómago vacío?"

_BASES = ("conversacional", "agente")
_LOW = {"type": "adaptive", "effort": "low"}
_BASE_THINKING: dict[str, Any] = {
    "conversacional": {"on": _LOW, "off": _LOW, "max_tokens_floor": 2048},
    "agente": {
        "on": {"type": "adaptive", "effort": "medium"},
        "off": {"type": "between_tools", "effort": "low"},
        "max_tokens_floor": 4096,
    },
}
_HIGH = {"type": "adaptive", "effort": "high"}
_KEY_THINKING: dict[str, Any] = {
    **{key: {"on": _HIGH, "off": _HIGH, "max_tokens_floor": 4096} for key in MODE_MODEL_KEYS},
    **{
        key: {"on": {"type": "between_tools"}, "off": {"type": "between_tools"}}
        for key in (MODEL_KEY_CLASSIFIER, MODEL_KEY_CONSOLIDATION)
    },
}


def _claude(*keys: str) -> dict[str, Any]:
    """La entrada anthropic con los dos alias base y las claves opcionales ``keys``."""
    return {
        "name": "claude",
        "protocol": "anthropic",
        "base_url": "https://claude.test/v1",
        "models": {name: f"base-{name}" for name in _BASES}
        | {key: f"propio-{key}" for key in keys},
        "thinking": _BASE_THINKING | {key: _KEY_THINKING[key] for key in keys},
    }


_BACKUP: dict[str, Any] = {
    "name": "respaldo",
    "base_url": "https://respaldo.test/v1",
    "models": {name: f"respaldo-{name}" for name in _BASES},
}

_TOOL_USE = {
    "type": "tool_use",
    "id": "toolu_1",
    "name": "calendar__list_events",
    "input": {"from_dt": "2026-12-30T00:00:00-03:00", "to_dt": "2026-12-31T00:00:00-03:00"},
}


def _text_block(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text}


class _Wire:
    """Los proveedores de prueba: guarda cada pedido y contesta lo que diga ``answers``."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, Any]]] = []
        self.answers: list[dict[str, Any]] = []
        self.claude_status = 200
        self.down: set[str] = set()
        self.refuses: set[str] = set()
        self.rejects: set[str] = set()
        self.empty: set[str] = set()
        self.limited: set[str] = set()
        # Modelos que arrancan el stream y se cortan: con texto o antes de escribir.
        self.cuts: dict[str, dict[str, Any]] = {}
        self.backup_status = 200
        self.retry_after: str | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        host, body = request.url.host, json.loads(request.content)
        self.sent.append((host, body))
        block = self.answers.pop(0) if self.answers else _text_block("vida")
        if host != "claude.test" and self.backup_status != 200:
            return httpx.Response(self.backup_status, json={"error": {"type": "x"}})
        if host != "claude.test":
            message = {"role": "assistant", "content": block["text"]}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return httpx.Response(200, json={"model": body["model"], "choices": [choice]})
        if body["model"] in self.down:
            raise httpx.ConnectError("caído", request=request)
        if self.claude_status != 200 or body["model"] in self.limited:
            headers = {"retry-after": self.retry_after} if self.retry_after else {}
            body_error = {"error": {"type": "x"}}
            status = 429 if body["model"] in self.limited else self.claude_status
            return httpx.Response(status, json=body_error, headers=headers)
        if body["model"] in self.rejects:
            return httpx.Response(400, json={"error": {"type": "invalid_request_error"}})
        if body["model"] in self.cuts:
            sse = _sse(body["model"], self.cuts[body["model"]], "end_turn")
            error = {"type": "error", "error": {"type": "api_error", "message": "x"}}
            cut = f"event: error\ndata: {json.dumps(error)}\n\n"
            return httpx.Response(200, text=sse.split("event: content_block_stop")[0] + cut)
        stop = "tool_use" if block["type"] == "tool_use" else "end_turn"
        if body["model"] in self.refuses:
            stop, block = "refusal", _text_block("")
        if body["model"] in self.empty:
            block = _text_block("")
        if body.get("stream"):
            return httpx.Response(200, text=_sse(body["model"], block, stop))
        return httpx.Response(
            200,
            json={
                "model": body["model"],
                "content": [block],
                "stop_reason": stop,
                "usage": {"input_tokens": 1, "output_tokens": 1},
            },
        )

    @property
    def models(self) -> list[str]:
        return [body["model"] for _, body in self.sent]


def _sse(model: str, block: dict[str, Any], stop: str) -> str:
    if block["type"] == "tool_use":
        start = {**block, "input": {}}
        delta = {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}
    else:
        start, delta = _text_block(""), {"type": "text_delta", "text": block["text"]}
    events: list[dict[str, Any]] = [
        {"type": "message_start", "message": {"model": model, "usage": {"input_tokens": 1}}},
        {"type": "content_block_start", "index": 0, "content_block": start},
        {"type": "content_block_delta", "index": 0, "delta": delta},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 1}},
        {"type": "message_stop"},
    ]
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> _Wire:
    wire = _Wire()
    monkeypatch.setattr(
        factory,
        "_provider_http_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(wire)),
    )
    monkeypatch.setattr(router_mod, "current_now", lambda *_a, **_k: _NOW)
    monkeypatch.setattr(router_mod, "render_context_block", AsyncMock(return_value=""))
    return wire


def _client(*providers: dict[str, Any]) -> LLMClient:
    settings = Settings(  # type: ignore[call-arg]
        _env_file=None,
        DATABASE_URL="postgresql://test:test@localhost/test",
        REDIS_URL="redis://localhost:6379/0",
        JWT_SECRET="test-secret",
        LLM_BACKEND="api",
        LLM_PROVIDERS=json.dumps(providers),
        llm_api_keys={p["name"]: "sk-test-0123" for p in providers},
    )
    return factory.build_llm_client(settings, load_llm_config())


async def _emit(_name: str, _payload: dict[str, str]) -> None:
    return None


async def _route(
    client: LLMClient,
    mode: Mode,
    text: str,
    *,
    history: list[ChatMessage] | None = None,
    live: bool = False,
    sensitive: bool = False,
) -> ChatResponse:
    return await route(
        ChatRequest(text=text, mode=mode, session_id="s-modelos", sensitive=sensitive),
        session=MagicMock(),
        user_id=uuid.UUID(int=1),
        llm_client=client,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        history=history,
        events=TurnEvents(_emit) if live else None,
    )


def _exchange(question: str, answer: str) -> list[ChatMessage]:
    return [
        ChatMessage(role="user", content=question),
        ChatMessage(role="assistant", content=answer),
    ]


def _base_model(mode: Mode) -> str:
    return f"base-{load_llm_config().modes[mode.value].model}"


# ---------------------------------------------------------------------------
# El turno
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("text", [_PLAIN, _HEALTH])
@pytest.mark.parametrize("mode", list(Mode))
async def test_without_optional_keys_the_turn_uses_the_mode_alias(
    wire: _Wire, mode: Mode, text: str, live: bool
) -> None:
    await _route(_client(_claude()), mode, text, live=live)

    [(_, body)] = wire.sent
    assert body["model"] == _base_model(mode)
    agent = _base_model(mode) == "base-agente"
    assert body["max_tokens"] == (4096 if agent else 2048)
    assert body["thinking"]["type"] == "adaptive"
    assert body["output_config"] == {"effort": "medium" if agent else "low"}


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("mode", list(Mode))
async def test_each_mode_uses_its_own_model_and_reasoning(
    wire: _Wire, mode: Mode, live: bool
) -> None:
    await _route(_client(_claude(*MODE_MODEL_KEYS)), mode, _PLAIN, live=live)

    [(_, body)] = wire.sent
    assert body["model"] == f"propio-{mode.value}"
    assert body["output_config"] == {"effort": "high"}
    assert body["max_tokens"] == 4096


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("mode", list(Mode))
async def test_a_health_turn_sends_what_it_would_send_without_keys(
    wire: _Wire, mode: Mode, live: bool
) -> None:
    # Historial largo: el recorte también tiene que ser el del alias base.
    history = _exchange("contame de la película " * 400, "Dale. " * 400) * 40
    await _route(_client(_claude()), mode, _HEALTH, history=history, live=live)
    await _route(_client(_claude(*MODE_MODEL_KEYS)), mode, _HEALTH, history=history, live=live)

    without_keys, with_keys = wire.sent
    assert with_keys == without_keys
    assert with_keys[1]["model"] == _base_model(mode)


async def test_a_mode_without_its_key_uses_its_alias(wire: _Wire) -> None:
    client = _client(_claude("estudio"))
    for mode in (Mode.ESTUDIO, Mode.BIENESTAR, Mode.PRODUCTIVIDAD):
        await _route(client, mode, _PLAIN)
    assert wire.models == ["propio-estudio", "base-conversacional", "base-agente"]


# El bloque como lo arma ``render_context_block``, con sus encabezados.
_MEMORY = _build_block(
    ["- Vive en Salta."], ["- [2026-12-01] Habló de un viaje."], ['- idioma: "es"']
)
_HEALTH_FACT = _build_block(["- Vive en Salta.", "- Toma losartán."], [], [])
_HEALTH_PREFERENCE = _build_block([], [], ['- hora_medicacion: "22:00"'])


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize(
    ("key", "sensitive", "text", "memory", "model"),
    [
        ("vida", False, _PLAIN, "", "propio-vida"),
        ("vida", False, _PLAIN, _MEMORY, "propio-vida"),
        ("estudio", False, _PLAIN, _MEMORY, "base-conversacional"),
        ("vida", True, _PLAIN, _MEMORY, "base-conversacional"),
        ("vida", False, _HEALTH, _MEMORY, "base-conversacional"),
        ("vida", False, _PLAIN, _HEALTH_FACT, "base-conversacional"),
        ("vida", False, _PLAIN, _HEALTH_PREFERENCE, "base-conversacional"),
    ],
    ids=["ok", "ok_con_memoria", "sin_clave", "delicado", "mensaje", "recuerdo", "preferencia"],
)
async def test_the_mode_model_needs_every_condition(
    wire: _Wire,
    monkeypatch: pytest.MonkeyPatch,
    key: str,
    sensitive: bool,
    text: str,
    memory: str,
    model: str,
    live: bool,
) -> None:
    monkeypatch.setattr(router_mod, "render_context_block", AsyncMock(return_value=memory))
    await _route(_client(_claude(key)), Mode.VIDA, text, sensitive=sensitive, live=live)
    assert wire.models == [model]


@pytest.mark.parametrize(
    ("is_sensitive", "model"), [(True, "base-conversacional"), (False, "propio-estudio")]
)
async def test_a_sensitive_episode_goes_to_the_base_model(
    wire: _Wire, monkeypatch: pytest.MonkeyPatch, is_sensitive: bool, model: str
) -> None:
    """La lista de palabras no lo reconoce: lo dice la marca de la base."""
    summary = "Contaste que la estabas pasando mal y te pasé líneas de ayuda."
    episode = EpisodicMemoryOut(
        id=uuid.UUID(int=2),
        user_id=uuid.UUID(int=1),
        session_id=uuid.UUID(int=3),
        summary=summary,
        is_sensitive=is_sensitive,
        retention_days=30,
        occurred_at=_NOW,
        topics={},
        created_at=_NOW,
        updated_at=_NOW,
    )
    ctx = MemoryContext(
        semantic_store=None,
        episodic_store=MagicMock(search=AsyncMock(return_value=[episode])),
        procedural_store=None,
        _default_reg=ToolRegistry([]),
        _memory_reg=None,
    )
    monkeypatch.setattr(router_mod, "build_memory_context", lambda **_k: ctx)
    monkeypatch.setattr(router_mod, "render_context_block", render_context_block)

    await _route(_client(_claude("estudio")), Mode.ESTUDIO, _PLAIN)

    assert wire.models == [model]
    assert summary in json.dumps(wire.sent[0][1], ensure_ascii=False)
    assert "sensitive" not in json.dumps(wire.sent[0][1])


async def test_a_request_without_the_mark_is_sensitive(wire: _Wire) -> None:
    request = ChatRequest(text=_PLAIN, mode=Mode.VIDA, session_id="s")
    assert request.sensitive is True
    common = request.model_copy(update={"sensitive": False})
    for one in (request, common):
        assert "sensitive" not in repr(one)
        assert "sensitive" not in one.model_dump_json()


@pytest.mark.parametrize(
    ("instruction", "model"),
    [
        ("Respondé más corto.", "propio-vida"),
        ("Seguí desde «tomá ibuprofeno».", "base-conversacional"),
    ],
)
async def test_the_word_list_reads_the_instruction(
    wire: _Wire, instruction: str, model: str
) -> None:
    await route(
        ChatRequest(
            text=_PLAIN,
            mode=Mode.VIDA,
            session_id="s",
            sensitive=False,
            instruction=instruction,
        ),
        session=MagicMock(),
        user_id=uuid.UUID(int=1),
        llm_client=_client(_claude("vida")),
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
    )
    assert wire.models == [model]


async def test_the_word_list_does_not_read_the_history(wire: _Wire) -> None:
    """El historial lo lee el clasificador: la lista solo sumaba falsas alarmas."""
    history = _exchange("¿Cada cuánto va el ibuprofeno?", "Depende.")
    await _route(_client(_claude("vida")), Mode.VIDA, _PLAIN, history=history)
    assert wire.models == ["propio-vida"]


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize(
    ("text", "model"),
    [("¿Qué tengo hoy?", "propio-productividad"), (_HEALTH, "base-agente")],
)
async def test_the_model_does_not_change_between_tool_rounds(
    wire: _Wire, text: str, model: str, live: bool
) -> None:
    # La respuesta de la segunda vuelta habla de salud: el modelo ya está elegido.
    wire.answers = [_TOOL_USE, _TOOL_USE, _text_block("Tenés turno con el dentista.")]
    await _route(_client(_claude("productividad")), Mode.PRODUCTIVIDAD, text, live=live)
    assert wire.models == [model] * 3
    assert all(body["tools"] for _, body in wire.sent)


async def test_the_choice_is_not_logged(wire: _Wire, caplog: pytest.LogCaptureFixture) -> None:
    client = _client(_claude("vida"))
    with caplog.at_level(logging.DEBUG):
        await _route(client, Mode.VIDA, _HEALTH)
        await _route(client, Mode.VIDA, _PLAIN, sensitive=True)
        wire.answers = [_text_block("vida delicado"), _text_block("vida comun")]
        for text in (_HEALTH, _PLAIN):
            await classify_mode(text, llm_client=client, previous_mode=None)
    logged = " ".join(record.getMessage() for record in caplog.records)
    assert "mode classified" in logged
    for trace in ("base-", "propio-", "conversacional", "salud", "ibuprofeno", "delicad", "comun"):
        assert trace not in logged


# ---------------------------------------------------------------------------
# Circuit breaker
# ---------------------------------------------------------------------------


async def _open_breaker(client: LLMClient, mode: Mode) -> None:
    for _ in range(5):
        await _route(client, mode, _PLAIN)


@pytest.fixture
def no_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(factory, "PROVIDER_MAX_ATTEMPTS", 1)


@pytest.mark.parametrize("live", [False, True])
async def test_a_model_down_does_not_cut_the_others(wire: _Wire, no_wait: None, live: bool) -> None:
    client = _client(_claude("vida", "estudio"))
    wire.down = {"propio-vida"}
    await _open_breaker(client, Mode.VIDA)
    wire.sent.clear()

    # El de Vida ya no se prueba: contesta el base, sin esperar.
    assert (await _route(client, Mode.VIDA, _PLAIN, live=live)).finish_reason == "stop"
    assert wire.models == ["base-conversacional"]
    for mode, text, model in (
        (Mode.ESTUDIO, _PLAIN, "propio-estudio"),
        (Mode.BIENESTAR, _PLAIN, "base-conversacional"),
        (Mode.VIDA, _HEALTH, "base-conversacional"),
    ):
        assert (await _route(client, mode, text, live=live)).finish_reason == "stop"
        assert wire.models[-1] == model


async def test_the_classifier_does_not_keep_the_breaker_of_a_mode_closed(
    wire: _Wire, no_wait: None
) -> None:
    """Con el mismo modelo, que ande para elegir el modo no dice que ande para contestar."""
    entry = _claude("clasificador", "vida")
    entry["models"]["clasificador"] = "propio-vida"
    client = _client(entry)
    for _ in range(5):
        wire.down = {"propio-vida"}
        await _route(client, Mode.VIDA, _PLAIN)
        wire.down = set()
        wire.answers = [_text_block("vida comun")]
        await classify_mode(_PLAIN, llm_client=client, previous_mode=None)
    wire.sent.clear()

    await _route(client, Mode.VIDA, _PLAIN)
    assert wire.models == ["base-conversacional"]


async def test_the_base_model_down_does_not_cut_a_mode_with_its_own(
    wire: _Wire, no_wait: None
) -> None:
    client = _client(_claude("vida"))
    wire.down = {"base-conversacional"}
    await _open_breaker(client, Mode.ESTUDIO)

    assert (await _route(client, Mode.VIDA, _PLAIN)).finish_reason == "stop"


@pytest.mark.parametrize("same_model", [False, True])
async def test_the_base_aliases_share_the_breaker(
    wire: _Wire, no_wait: None, same_model: bool
) -> None:
    """También una clave que apunta al modelo de un alias base: es el mismo modelo."""
    entry = _claude("memoria") if same_model else _claude()
    if same_model:
        entry["models"]["memoria"] = "base-agente"
    client = _client(entry)
    wire.down = {"base-conversacional"}
    await _open_breaker(client, Mode.ESTUDIO)
    wire.sent.clear()

    assert (await _route(client, Mode.MEMORIA, _PLAIN)).finish_reason == "degraded"
    assert wire.sent == []


# ---------------------------------------------------------------------------
# El modelo propio falla: contesta el base, una sola vez
# ---------------------------------------------------------------------------


def _shown(events: list[tuple[str, dict[str, str]]]) -> str:
    return "".join(payload["delta"] for name, payload in events if name == "token")


async def _live(client: LLMClient, mode: Mode, text: str) -> tuple[ChatResponse, str]:
    events: list[tuple[str, dict[str, str]]] = []

    async def _keep(name: str, payload: dict[str, str]) -> None:
        events.append((name, payload))

    response = await route(
        ChatRequest(text=text, mode=mode, session_id="s", sensitive=False),
        session=MagicMock(),
        user_id=uuid.UUID(int=1),
        llm_client=client,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
        events=TurnEvents(_keep),
    )
    return response, _shown(events)


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("failure", ["down", "refuses", "empty"])
async def test_the_base_model_answers_if_the_own_one_fails(
    wire: _Wire, no_wait: None, failure: str, live: bool
) -> None:
    getattr(wire, failure).add("propio-vida")
    client = _client(_claude("vida"))

    response = await _route(client, Mode.VIDA, _PLAIN, live=live)

    assert (response.text, response.finish_reason) == ("vida", "stop")
    assert wire.models == ["propio-vida", "base-conversacional"]


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize("base_open", [False, True])
async def test_a_429_of_the_own_model_goes_to_the_base_one_without_waiting(
    wire: _Wire, live: bool, base_open: bool
) -> None:
    """Con el base también caído, esperar es lo único que queda."""
    wire.limited, wire.retry_after = {"propio-vida"}, "10"
    client = _client(_claude("vida"))
    if base_open:
        breaker = client._breaker(  # type: ignore[attr-defined]
            client._pool.clients[0],  # type: ignore[attr-defined]
            "conversacional",
        )
        for _ in range(5):
            breaker.record_failure()
    waits: list[float] = []

    async def _sleep(delay: float) -> None:
        waits.append(delay)
        wire.limited = set()

    client._sleep = _sleep  # type: ignore[attr-defined]

    assert (await _route(client, Mode.VIDA, _PLAIN, live=live)).finish_reason == "stop"
    assert waits == ([10.0] if base_open else [])
    assert wire.models == ["propio-vida", "propio-vida" if base_open else "base-conversacional"]


@pytest.mark.parametrize("live", [False, True])
async def test_the_base_model_is_asked_only_once(wire: _Wire, no_wait: None, live: bool) -> None:
    wire.down = {"propio-vida", "base-conversacional"}
    response = await _route(_client(_claude("vida")), Mode.VIDA, _PLAIN, live=live)
    assert response.finish_reason == "degraded"
    assert wire.models == ["propio-vida", "base-conversacional"]


@pytest.mark.parametrize(
    ("started", "models", "shown"),
    [
        ("", ["propio-vida", "base-conversacional"], "vida"),
        # El comienzo retenido (podría ser la línea del registro) no se vio ni se arrastra.
        ("[Regis", ["propio-vida", "base-conversacional"], "vida"),
        ("Hola, ", ["propio-vida"], "Hola, "),
    ],
)
async def test_a_cut_stream_changes_model_only_without_text_shown(
    wire: _Wire, no_wait: None, started: str, models: list[str], shown: str
) -> None:
    wire.cuts = {"propio-vida": _text_block(started)}
    response, seen = await _live(_client(_claude("vida")), Mode.VIDA, _PLAIN)
    assert wire.models == models
    assert seen.startswith(shown)
    assert response.finish_reason == ("stop" if len(models) == 2 else "degraded")
    if response.finish_reason == "stop":
        assert seen == shown


@pytest.mark.parametrize("live", [False, True])
async def test_after_a_tool_the_model_does_not_change(
    wire: _Wire, no_wait: None, monkeypatch: pytest.MonkeyPatch, live: bool
) -> None:
    client = _client(_claude("productividad"))
    wire.answers = [_TOOL_USE]
    seen = wire.__class__.__call__

    def _down_after_the_first(self: _Wire, request: httpx.Request) -> httpx.Response:
        response = seen(self, request)
        self.down = {"propio-productividad"}
        return response

    monkeypatch.setattr(_Wire, "__call__", _down_after_the_first)
    response = await _route(client, Mode.PRODUCTIVIDAD, "¿Qué tengo hoy?", live=live)
    assert response.finish_reason == "degraded"
    assert wire.models == ["propio-productividad"] * 2


async def test_after_falling_back_the_base_model_keeps_the_turn(wire: _Wire, no_wait: None) -> None:
    wire.refuses = {"propio-productividad"}
    wire.answers = [_text_block(""), _TOOL_USE, _text_block("Nada para hoy.")]
    response = await _route(
        _client(_claude("productividad")), Mode.PRODUCTIVIDAD, "¿Qué tengo hoy?"
    )
    assert response.text == "Nada para hoy."
    assert wire.models == ["propio-productividad", "base-agente", "base-agente"]


@pytest.mark.parametrize("live", [False, True])
async def test_the_base_model_gets_only_the_time_left(
    monkeypatch: pytest.MonkeyPatch, live: bool
) -> None:
    """Entre los dos no pasan el presupuesto de un turno."""
    monkeypatch.setattr(tool_loop, "PROVIDER_TOTAL_BUDGET_S", 0.05)
    asked: list[str] = []

    class _Hung(FakeLlmClient):
        async def complete(self, *, model: str, **kwargs: Any) -> Any:
            asked.append(model)
            if model == "vida":
                raise LlmUnavailableError("caído")
            async with asyncio.timeout(kwargs["budget_s"]):
                await asyncio.sleep(60)

        async def stream(self, *, model: str, **_kwargs: Any) -> Any:
            asked.append(model)
            if model == "vida":
                raise LlmUnavailableError("caído")
            await asyncio.sleep(60)
            yield CompletionChunk(delta_text="tarde")

    client = _Hung(models=frozenset({"conversacional", "agente", "vida"}))
    monkeypatch.setattr(router_mod, "render_context_block", AsyncMock(return_value=""))
    async with asyncio.timeout(5):
        if live:
            response = await _route(client, Mode.VIDA, _PLAIN, live=True)
            assert response.finish_reason == "degraded"
        else:
            with pytest.raises(TimeoutError):
                await _route(client, Mode.VIDA, _PLAIN)
    assert asked == ["vida", "conversacional"]


async def test_a_hung_base_model_opens_its_breaker_through_the_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con los dos caídos nadie sigue esperando: a la quinta se abre también el del base."""
    monkeypatch.setattr(tool_loop, "PROVIDER_TOTAL_BUDGET_S", 0.05)
    monkeypatch.setattr(router_mod, "render_context_block", AsyncMock(return_value=""))
    asked: list[str] = []

    class _Provider(FakeLlmClient):
        def model_id(self, model: str) -> str:
            return "chico" if model == "vida" else "grande"

        async def complete(self, *, model: str, **_kwargs: Any) -> Any:
            asked.append(model)
            if model == "vida":
                raise LlmAuthError("no")
            await asyncio.sleep(60)

    provider = _Provider(models=frozenset({"conversacional", "agente", "vida"}))
    client = ResilientClient(ClientPool([provider], FirstHealthy()))
    for _ in range(6):
        assert (await _route(client, Mode.VIDA, _PLAIN)).finish_reason == "degraded"
    assert asked.count("conversacional") == 5


@pytest.mark.parametrize("live", [False, True])
@pytest.mark.parametrize(
    ("failure", "reasons"),
    [
        ("rejects", ("LlmBadRequestError", "LlmBadRequestError")),
        ("down", ("degraded", "LlmUnavailableError")),
        # Un rechazo depende de lo que escribió la persona: no se loguea.
        ("refuses", None),
    ],
)
async def test_a_failure_of_the_own_model_leaves_a_warning(
    wire: _Wire,
    no_wait: None,
    caplog: pytest.LogCaptureFixture,
    failure: str,
    reasons: tuple[str, str] | None,
    live: bool,
) -> None:
    """Con la clave y el tipo de error, y nada más."""
    getattr(wire, failure).add("propio-vida")
    with caplog.at_level(logging.INFO, logger="app.llm.tool_loop"):
        await _route(_client(_claude("vida")), Mode.VIDA, _PLAIN, live=live)
    logged = [r.getMessage() for r in caplog.records if r.name == "app.llm.tool_loop"]
    assert logged == (
        [f"tool_loop: falló el modelo de vida, sigue el base ({reasons[live]})"] if reasons else []
    )


async def test_a_request_the_own_model_rejects_goes_to_the_base_one(wire: _Wire) -> None:
    """Un 400 (p.ej. un ``thinking`` que ese modelo no acepta) no abre ningún breaker."""
    wire.rejects.add("propio-vida")
    client = _client(_claude("vida"))
    for _ in range(6):
        assert (await _route(client, Mode.VIDA, _PLAIN)).finish_reason == "stop"
    assert wire.models == ["propio-vida", "base-conversacional"] * 6


async def test_the_history_is_trimmed_for_the_model_that_was_chosen(wire: _Wire) -> None:
    """La reserva de la clave es mayor que la del alias: con la marca entra menos historial."""
    # Bloques de intercambios más chicos que la diferencia entre las dos reservas.
    history = _exchange("contame de la película " * 20, "Dale. " * 20) * 200
    client = _client(_claude("vida"))
    await _route(client, Mode.VIDA, _PLAIN, history=history)
    await _route(client, Mode.VIDA, _PLAIN, history=history, sensitive=True)
    await _route(_client(_claude()), Mode.VIDA, _PLAIN, history=history)

    (_, own), (_, base), (_, without_keys) = wire.sent
    assert (own["model"], base["model"]) == ("propio-vida", "base-conversacional")
    assert 1 < len(own["messages"]) < len(base["messages"]) < len(history)
    assert base == without_keys


# ---------------------------------------------------------------------------
# Dos proveedores
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("mode", "backup_model"),
    [(Mode.ESTUDIO, "respaldo-conversacional"), (Mode.MEMORIA, "respaldo-agente")],
)
async def test_a_provider_without_the_key_is_still_the_backup(
    wire: _Wire, mode: Mode, backup_model: str
) -> None:
    client = _client(_claude("estudio", "memoria"), _BACKUP)
    wire.claude_status = 401
    response = await _route(client, mode, _PLAIN)

    assert response.finish_reason == "stop"
    assert wire.sent[-1][0] == "respaldo.test"
    assert wire.models[0] == f"propio-{mode.value}"
    assert wire.models[-1] == backup_model


@pytest.mark.parametrize("backup_open", [False, True])
async def test_a_429_waits_if_the_backup_has_that_model_down(
    wire: _Wire, backup_open: bool
) -> None:
    """Cuenta el breaker de ese modelo en el segundo proveedor, no el del proveedor."""
    backup = {**_BACKUP, "models": {**_BACKUP["models"], "vida": "respaldo-vida"}}
    client = _client(_claude("vida"), backup)
    if backup_open:
        breaker = client._breaker(client._pool.clients[1], "vida")  # type: ignore[attr-defined]
        for _ in range(5):
            breaker.record_failure()
    waits: list[float] = []

    async def _sleep(delay: float) -> None:
        waits.append(delay)
        wire.claude_status = 200

    client._sleep = _sleep  # type: ignore[attr-defined]
    wire.claude_status, wire.retry_after = 429, "10"

    # Sin ``backup_model``: el base también es un respaldo, y ahí no esperaría.
    result = await client.complete(model="vida", messages=[ChatMessage(role="user", content="a")])
    assert result.finish_reason == "stop"
    assert waits == ([10.0] if backup_open else [])
    assert wire.models == ["propio-vida", "propio-vida" if backup_open else "respaldo-vida"]


async def test_a_key_of_the_backup_does_not_change_the_priority(wire: _Wire) -> None:
    backup = {**_BACKUP, "models": {**_BACKUP["models"], "estudio": "respaldo-estudio"}}
    await _route(_client(_claude(), backup), Mode.ESTUDIO, _PLAIN)
    [(host, body)] = wire.sent
    assert (host, body["model"]) == ("claude.test", "base-conversacional")
    assert body["output_config"] == {"effort": "low"}


# ---------------------------------------------------------------------------
# Clasificador, consolidación y agent_pass
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("keys", "text", "model"),
    [
        ((), _PLAIN, "base-agente"),
        ((MODEL_KEY_CLASSIFIER,), _PLAIN, "propio-clasificador"),
        # Elige el modo y no contesta: la salud no lo cambia, y su modelo no delata nada.
        ((MODEL_KEY_CLASSIFIER,), _HEALTH, "propio-clasificador"),
        ((), _HEALTH, "base-agente"),
        (MODE_MODEL_KEYS, _PLAIN, "base-agente"),
    ],
)
async def test_classifier_model(wire: _Wire, keys: tuple[str, ...], text: str, model: str) -> None:
    await classify_mode(text, llm_client=_client(_claude(*keys)), previous_mode=None)
    [(_, body)] = wire.sent
    assert body["model"] == model
    # Sin razonar y sin piso: contesta en 16 tokens, o en 24 si marca además lo delicado.
    assert body["max_tokens"] == (24 if keys == MODE_MODEL_KEYS else 16)


_OPS = json.dumps([{"op": "ADD", "layer": "semantic", "content": "Vivís en Salta."}])
_SUMMARY = json.dumps({"summary": "Charlaron de su semana.", "topics": {}})


@pytest.mark.parametrize(
    ("keys", "user_msg", "model", "audited"),
    [
        ((), "Vivo en Salta", "base-agente", "base-agente"),
        ((), _HEALTH, "base-agente", "base-agente"),
        (("clasificador", "vida"), "Vivo en Salta", "base-agente", "base-agente"),
        ((MODEL_KEY_CONSOLIDATION,), "Vivo en Salta", "propio-consolidacion", "consolidacion"),
        # Lo auditado es igual en los dos: el id diría que el recuerdo es de salud.
        ((MODEL_KEY_CONSOLIDATION,), _HEALTH, "base-agente", "consolidacion"),
    ],
)
async def test_consolidation_model_and_audit(
    wire: _Wire, keys: tuple[str, ...], user_msg: str, model: str, audited: str
) -> None:
    engine = AgentMemoryEngine(_client(_claude(*keys)))
    wire.answers = [_text_block(_OPS), _text_block(control_ok(_OPS)), _text_block(_SUMMARY)]

    turn = await engine.consolidate(user_msg=user_msg, model_response="Dale.", mode="memoria")
    summary = await engine.summarize(transcript=f"Usuario: {user_msg}", mode="memoria")

    # La extracción, el control y el resumen.
    assert wire.models == [model] * 3
    assert (turn.model_id, summary.model_id) == (audited, audited)


async def test_consolidation_reads_the_offer_it_answers(wire: _Wire) -> None:
    """«Dale» solo es de salud por lo que Ynara había ofrecido recordar."""
    engine = AgentMemoryEngine(_client(_claude(MODEL_KEY_CONSOLIDATION)))
    wire.answers = [_text_block("[]")]
    await engine.consolidate(
        user_msg="dale",
        model_response="Listo.",
        mode="vida",
        previous_response="¿Querés que recuerde que tomás losartán?",
    )
    assert wire.models == ["base-agente"]


async def test_agent_pass_uses_the_base_alias(wire: _Wire, monkeypatch: pytest.MonkeyPatch) -> None:
    """No pasa por el clasificador: sin la marca, contesta el modelo base."""
    monkeypatch.setattr(agent_pass, "record_usage_apart", AsyncMock())
    client = _client(_claude("productividad", MODEL_KEY_CONSOLIDATION))
    await agent_pass._async_agent_pass(
        user_id=str(uuid.UUID(int=1)),
        session_id="s",
        user_msg="Tengo reunión mañana",
        model_response="Dale.",
        mode="productividad",
        llm_client=client,
        session=MagicMock(spec=AsyncSession),
    )
    assert wire.models == ["base-agente"]
