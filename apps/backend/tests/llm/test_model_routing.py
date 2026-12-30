"""Un modelo propio por modo o tarea interna (ADR-044), hasta el pedido HTTP.

Corre ``route``, el clasificador, la consolidación y ``agent_pass`` con los clientes que
arma la factory y un transporte falso: lo que se mira es el body que sale, sin red.

- Sin claves opcionales, los pedidos usan el alias del modo, hable o no de salud.
- Con claves, cada modo usa su modelo, y un texto de salud manda byte a byte lo mismo que
  mandaría sin ellas.
- La clave se elige una vez por turno, y un proveedor que no la declara sigue de respaldo.
"""

from __future__ import annotations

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
from app.llm.clients import factory
from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.llm.config import load_llm_config
from app.llm.memory_engine import AgentMemoryEngine
from app.llm.mode_classifier import classify_mode
from app.llm.model_routing import turn_texts
from app.llm.router import route
from app.llm.schemas import ChatMessage, ChatRequest, ChatResponse
from app.llm.turn_events import TurnEvents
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

    def __call__(self, request: httpx.Request) -> httpx.Response:
        host, body = request.url.host, json.loads(request.content)
        self.sent.append((host, body))
        block = self.answers.pop(0) if self.answers else _text_block("vida")
        if host != "claude.test":
            message = {"role": "assistant", "content": block["text"]}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return httpx.Response(200, json={"model": body["model"], "choices": [choice]})
        if body["model"] in self.down:
            raise httpx.ConnectError("caído", request=request)
        if self.claude_status != 200:
            return httpx.Response(self.claude_status, json={"error": {"type": "x"}})
        stop = "tool_use" if block["type"] == "tool_use" else "end_turn"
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
) -> ChatResponse:
    return await route(
        ChatRequest(text=text, mode=mode, session_id="s-modelos"),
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


async def test_a_follow_up_is_health_by_the_last_two_exchanges(wire: _Wire) -> None:
    client = _client(_claude("vida"))
    health = _exchange("¿Cada cuánto va el ibuprofeno?", "Depende.")
    chat = _exchange("¿Viste la peli?", "Sí, muy buena.")
    for history in (health, health + chat, health + chat + chat):
        await _route(client, Mode.VIDA, "¿y si ya tomé una?", history=history)
    # Con dos intercambios en el medio ya es otro tema.
    assert wire.models == ["base-conversacional", "base-conversacional", "propio-vida"]


def test_turn_texts_reads_the_message_and_two_exchanges() -> None:
    history = _exchange("a", "b") + _exchange("c", "d") + _exchange("e", "f")
    assert turn_texts("g", history) == ["g", "f", "e", "d", "c"]
    assert turn_texts("g", []) == ["g"]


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
    with caplog.at_level(logging.DEBUG):
        await _route(_client(_claude("vida")), Mode.VIDA, _HEALTH)
    logged = " ".join(record.getMessage() for record in caplog.records)
    for trace in ("base-", "propio-", "conversacional", "salud", "ibuprofeno"):
        assert trace not in logged


# ---------------------------------------------------------------------------
# Circuit breaker
# ---------------------------------------------------------------------------


async def _open_breaker(client: LLMClient, mode: Mode) -> None:
    for _ in range(5):
        assert (await _route(client, mode, _PLAIN)).finish_reason == "degraded"


@pytest.fixture
def no_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(factory, "PROVIDER_MAX_ATTEMPTS", 1)


@pytest.mark.parametrize("live", [False, True])
async def test_a_model_down_does_not_cut_the_others(wire: _Wire, no_wait: None, live: bool) -> None:
    client = _client(_claude("vida", "estudio"))
    wire.down = {"propio-vida"}
    await _open_breaker(client, Mode.VIDA)
    wire.sent.clear()

    assert (await _route(client, Mode.VIDA, _PLAIN, live=live)).finish_reason == "degraded"
    assert wire.sent == []
    for mode, text, model in (
        (Mode.ESTUDIO, _PLAIN, "propio-estudio"),
        (Mode.BIENESTAR, _PLAIN, "base-conversacional"),
        (Mode.VIDA, _HEALTH, "base-conversacional"),
    ):
        assert (await _route(client, mode, text, live=live)).finish_reason == "stop"
        assert wire.models[-1] == model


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
    # Sin razonar y sin piso: contesta en 16 tokens.
    assert body["max_tokens"] == 16


_OPS = json.dumps([{"op": "ADD", "layer": "semantic", "content": "Vivís en Salta."}])
_SUMMARY = json.dumps({"summary": "Charlaron de su semana.", "topics": {}})


@pytest.mark.parametrize(
    ("keys", "user_msg", "model", "audited"),
    [
        ((), "Vivo en Salta", "base-agente", "base-agente"),
        ((), _HEALTH, "base-agente", "base-agente"),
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


@pytest.mark.parametrize(
    ("user_msg", "model"),
    [("Tengo reunión mañana", "propio-productividad"), ("Tengo turno médico", "base-agente")],
)
async def test_agent_pass_uses_the_model_of_the_mode(
    wire: _Wire, monkeypatch: pytest.MonkeyPatch, user_msg: str, model: str
) -> None:
    monkeypatch.setattr(agent_pass, "record_usage_apart", AsyncMock())
    client = _client(_claude("productividad", MODEL_KEY_CONSOLIDATION))
    await agent_pass._async_agent_pass(
        user_id=str(uuid.UUID(int=1)),
        session_id="s",
        user_msg=user_msg,
        model_response="Dale.",
        mode="productividad",
        llm_client=client,
        session=MagicMock(spec=AsyncSession),
    )
    assert wire.models == [model]
