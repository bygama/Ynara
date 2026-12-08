"""El uso de tokens que informa el proveedor, en ``complete`` y en ``stream`` (sin red).

- Chat Completions: ``usage`` ausente en ``complete`` -> ``usage_reported=False``; en
  streaming, ``stream_options.include_usage`` solo si la entrada lo declara, y el
  ``usage`` del evento final (con ``choices`` vacío o junto al ``finish_reason``) sale
  como ``CompletionChunk.usage``.
- Messages API: entrada de ``message_start`` + salida de ``message_delta`` en el chunk
  del cierre; sin uso de entrada no se informa un uso a medias.
- ``LlmProvider.stream_usage`` no aplica a una entrada ``anthropic``.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from app.core.llm_providers import AliasThinking, LlmProvider, ThinkingMode
from app.llm.clients.providers._anthropic_stream import AnthropicStreamDecoder
from app.llm.clients.providers._anthropic_wire import parse_message
from app.llm.clients.providers._stream import StreamDecoder
from app.llm.clients.providers.openai_compat import OpenAICompatClient
from app.llm.schemas import ChatMessage, CompletionChunk, TokenUsage

_BASE_URL = "https://proveedor.test/v1"
_MODEL_ID = "org/agent-model"


def _openai_client(handler: Any, *, stream_usage: bool) -> OpenAICompatClient:
    return OpenAICompatClient(
        name="principal",
        base_url=_BASE_URL,
        api_key=SecretStr("sk-test-0123456789abcdef"),
        model_map={"agente": _MODEL_ID},
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        stream_usage=stream_usage,
    )


def _sse(*events: dict[str, Any] | str) -> bytes:
    lines = [f"data: {e if isinstance(e, str) else json.dumps(e)}\n\n" for e in events]
    return "".join(lines).encode("utf-8")


def _choice(finish_reason: str | None = None, **delta: Any) -> dict[str, Any]:
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]}


# ---------- Chat Completions: complete ----------


async def test_complete_without_usage_is_not_reported() -> None:
    """Sin ``usage`` en la respuesta, los tokens quedan en 0 pero marcados como no informados."""
    body = {"model": _MODEL_ID, "choices": [{"message": {"content": "hola"}}]}
    client = _openai_client(lambda _req: httpx.Response(200, json=body), stream_usage=False)
    result = await client.complete(
        model="agente", messages=[ChatMessage(role="user", content="hola")]
    )
    assert result.usage_reported is False
    assert (result.prompt_tokens, result.completion_tokens) == (0, 0)


async def test_complete_with_usage_is_reported() -> None:
    body = {
        "model": "org/agent-model-2026",
        "choices": [{"message": {"content": "hola"}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 120, "completion_tokens": 30},
    }
    client = _openai_client(lambda _req: httpx.Response(200, json=body), stream_usage=False)
    result = await client.complete(
        model="agente", messages=[ChatMessage(role="user", content="hola")]
    )
    assert result.usage_reported is True
    assert (result.prompt_tokens, result.completion_tokens) == (120, 30)
    assert result.model_name == "org/agent-model-2026"


# ---------- Chat Completions: stream ----------


async def _stream_payload_and_chunks(
    body: bytes, *, stream_usage: bool
) -> tuple[dict[str, Any], list[CompletionChunk]]:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["payload"] = json.loads(request.content)
        return httpx.Response(200, content=body, headers={"content-type": "text/event-stream"})

    client = _openai_client(handler, stream_usage=stream_usage)
    chunks = [
        chunk
        async for chunk in client.stream(
            model="agente", messages=[ChatMessage(role="user", content="hola")]
        )
    ]
    return captured["payload"], chunks


@pytest.mark.parametrize("stream_usage", [True, False])
async def test_stream_asks_for_usage_only_when_declared(stream_usage: bool) -> None:
    body = _sse(_choice("stop", content="ok"), "[DONE]")
    payload, _chunks = await _stream_payload_and_chunks(body, stream_usage=stream_usage)
    if stream_usage:
        assert payload["stream_options"] == {"include_usage": True}
    else:
        assert "stream_options" not in payload


async def test_complete_never_sends_stream_options() -> None:
    captured: dict[str, Any] = {}
    body = {"choices": [{"message": {"content": "hola"}}]}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["payload"] = json.loads(request.content)
        return httpx.Response(200, json=body)

    client = _openai_client(handler, stream_usage=True)
    await client.complete(model="agente", messages=[ChatMessage(role="user", content="hola")])
    assert "stream_options" not in captured["payload"]


async def test_stream_usage_in_final_event_without_choices() -> None:
    """El evento del ``usage`` (``choices: []``) llega después del ``finish_reason``."""
    body = _sse(
        _choice(content="Hola"),
        _choice("stop"),
        {
            "model": "org/agent-model-2026",
            "choices": [],
            "usage": {"prompt_tokens": 42, "completion_tokens": 7},
        },
        "[DONE]",
    )
    _payload, chunks = await _stream_payload_and_chunks(body, stream_usage=True)
    assert "".join(c.delta_text for c in chunks) == "Hola"
    usages = [c.usage for c in chunks if c.usage is not None]
    assert usages == [
        TokenUsage(prompt_tokens=42, completion_tokens=7, model_name="org/agent-model-2026")
    ]
    # El chunk del uso no trae texto ni cambia el finish_reason.
    assert chunks[-1].delta_text == ""
    assert chunks[-1].finish_reason is None


def test_decoder_usage_next_to_finish_reason_uses_requested_model() -> None:
    """Un proveedor que manda el ``usage`` en el evento del cierre y sin ``model``."""
    decoder = StreamDecoder(model_id=_MODEL_ID)
    event = {**_choice("stop"), "usage": {"prompt_tokens": 5, "completion_tokens": 2}}
    chunk = decoder.feed(json.dumps(event))
    assert chunk is not None
    assert chunk.finish_reason == "stop"
    assert chunk.usage == TokenUsage(prompt_tokens=5, completion_tokens=2, model_name=_MODEL_ID)


def test_decoder_null_usage_is_ignored() -> None:
    """``usage: null`` en los chunks intermedios (algunos proveedores lo mandan) no cuenta."""
    decoder = StreamDecoder(model_id=_MODEL_ID)
    chunk = decoder.feed(json.dumps({**_choice(content="hola"), "usage": None}))
    assert chunk is not None
    assert chunk.usage is None
    assert decoder.feed(json.dumps({"choices": [], "usage": None})) is None


# ---------- Messages API ----------


def _anthropic(*events: dict[str, Any]) -> list[CompletionChunk]:
    decoder = AnthropicStreamDecoder(model_id="modelo-pedido")
    chunks = [decoder.feed(json.dumps(event)) for event in events]
    return [chunk for chunk in chunks if chunk is not None]


def _message_start(usage: dict[str, Any] | None, model: str = "modelo-real") -> dict[str, Any]:
    message: dict[str, Any] = {"id": "msg_1", "type": "message", "model": model, "content": []}
    if usage is not None:
        message["usage"] = usage
    return {"type": "message_start", "message": message}


def test_anthropic_stream_usage_from_start_and_delta() -> None:
    """Entrada (con caché) de ``message_start`` + salida de ``message_delta``."""
    chunks = _anthropic(
        _message_start(
            {
                "input_tokens": 100,
                "cache_read_input_tokens": 400,
                "cache_creation_input_tokens": 50,
                "output_tokens": 1,
            }
        ),
        {
            "type": "content_block_start",
            "index": 0,
            "content_block": {"type": "text", "text": ""},
        },
        {
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "text_delta", "text": "Hola"},
        },
        {"type": "content_block_stop", "index": 0},
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"output_tokens": 12},
        },
        {"type": "message_stop"},
    )
    final = chunks[-1]
    assert final.finish_reason == "stop"
    assert final.usage == TokenUsage(
        prompt_tokens=550,
        completion_tokens=12,
        model_name="modelo-real",
        cache_read_tokens=400,
        cache_creation_tokens=50,
    )
    assert [c.usage for c in chunks[:-1]] == [None] * (len(chunks) - 1)


def test_anthropic_stream_delta_with_input_overrides_start() -> None:
    """Si ``message_delta`` trae la entrada (acumulado final), manda esa."""
    chunks = _anthropic(
        _message_start({"input_tokens": 10, "output_tokens": 1}),
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"input_tokens": 30, "output_tokens": 4},
        },
    )
    assert chunks[-1].usage == TokenUsage(
        prompt_tokens=30, completion_tokens=4, model_name="modelo-real"
    )


def test_anthropic_stream_null_fields_in_delta_fall_back_to_start() -> None:
    """La API define nulables los contadores de ``message_delta``: un ``null`` (o un campo
    ausente) no pisa el valor de ``message_start``, campo por campo."""
    chunks = _anthropic(
        _message_start({"input_tokens": 10, "cache_read_input_tokens": 5000, "output_tokens": 1}),
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"input_tokens": None, "cache_read_input_tokens": None, "output_tokens": 3},
        },
    )
    assert chunks[-1].usage == TokenUsage(
        prompt_tokens=5010,
        completion_tokens=3,
        model_name="modelo-real",
        cache_read_tokens=5000,
    )
    chunks = _anthropic(
        _message_start({"input_tokens": 10, "cache_read_input_tokens": 5000, "output_tokens": 1}),
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"input_tokens": 12, "output_tokens": 3},
        },
    )
    assert chunks[-1].usage is not None
    assert chunks[-1].usage.prompt_tokens == 5012


def test_anthropic_stream_without_input_usage_reports_nothing() -> None:
    """Sin la entrada en ningún evento, el uso queda desconocido (no se manda a medias)."""
    chunks = _anthropic(
        _message_start(None),
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"output_tokens": 4},
        },
    )
    assert chunks[-1].finish_reason == "stop"
    assert chunks[-1].usage is None


def test_anthropic_complete_without_usage_is_not_reported() -> None:
    body = {"model": "m", "content": [{"type": "text", "text": "hola"}], "stop_reason": "end_turn"}
    result = parse_message(body, provider="claude", model_id="m", latency_ms=1.0)
    assert result.usage_reported is False


# ---------- config ----------


def test_stream_usage_is_openai_only() -> None:
    thinking = {
        alias: AliasThinking(
            on=ThinkingMode(type="adaptive", effort="low"),
            off=ThinkingMode(type="adaptive", effort="low"),
            max_tokens_floor=2048,
        )
        for alias in ("conversacional", "agente")
    }
    with pytest.raises(ValidationError, match="stream_usage"):
        LlmProvider(
            name="claude",
            protocol="anthropic",
            base_url="https://api.anthropic.test/v1",
            models={"conversacional": "a", "agente": "b"},
            thinking=thinking,
            stream_usage=True,
        )
    provider = LlmProvider(
        name="principal",
        base_url=_BASE_URL,
        models={"conversacional": "a", "agente": "b"},
        stream_usage=True,
    )
    assert provider.stream_usage is True
