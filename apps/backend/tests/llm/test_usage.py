"""``UsageTally`` y ``MeteredClient``: el uso de las llamadas de un turno (sin red ni DB).

El medidor envuelve el cliente del turno y anota cada llamada por modelo: los tokens
informados, las degradadas no, y las que respondieron sin uso como desconocidas (no
gratis). También a través del ``ResilientClient``, que deja pasar el uso tal cual en
``complete`` y en ``stream``.
"""

from __future__ import annotations

import pytest

from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.resilient import ResilientClient
from app.llm.errors import LlmUnavailableError, degraded_response
from app.llm.schemas import ChatMessage, CompletionChunk, CompletionResult, TokenUsage
from app.llm.usage import MeteredClient, ModelUsage, UsageTally

_MODEL = "agente"
_MESSAGES = [ChatMessage(role="user", content="hola")]


def _result(
    *, prompt: int = 10, completion: int = 5, model: str = "org/agente", reported: bool = True
) -> CompletionResult:
    return CompletionResult(
        text="ok",
        finish_reason="stop",
        prompt_tokens=prompt,
        completion_tokens=completion,
        model_name=model,
        latency_ms=1.0,
        usage_reported=reported,
    )


def _fake() -> FakeLlmClient:
    return FakeLlmClient(models=frozenset({_MODEL}))


async def _drain(client: MeteredClient) -> list[CompletionChunk]:
    return [chunk async for chunk in client.stream(model=_MODEL, messages=_MESSAGES)]


# ---------- complete ----------


async def test_complete_sums_calls_per_model() -> None:
    """Varias llamadas del turno (tool loop) se suman; un respaldo con otro modelo va aparte."""
    fake = _fake()
    fake.queue_result(_result(prompt=100, completion=20))
    fake.queue_result(_result(prompt=150, completion=30))
    fake.queue_result(_result(prompt=7, completion=3, model="otro/modelo"))
    tally = UsageTally()
    client = MeteredClient(fake, tally)
    for _ in range(3):
        await client.complete(model=_MODEL, messages=_MESSAGES)
    assert tally.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=250, completion_tokens=50, calls=2),
        "otro/modelo": ModelUsage(prompt_tokens=7, completion_tokens=3, calls=1),
    }


async def test_complete_returns_the_inner_result_untouched() -> None:
    fake = _fake()
    expected = _result()
    fake.queue_result(expected)
    client = MeteredClient(fake, UsageTally())
    assert await client.complete(model=_MODEL, messages=_MESSAGES) is expected
    assert fake.complete_calls[0]["model"] == _MODEL


async def test_degraded_result_is_not_counted() -> None:
    fake = _fake()
    fake.queue_result(degraded_response(text="perdón", model_name=_MODEL))
    tally = UsageTally()
    await MeteredClient(fake, tally).complete(model=_MODEL, messages=_MESSAGES)
    assert tally.by_model() == {}


async def test_result_without_usage_counts_as_unknown_not_free() -> None:
    fake = _fake()
    fake.queue_result(_result(prompt=0, completion=0, reported=False))
    tally = UsageTally()
    await MeteredClient(fake, tally).complete(model=_MODEL, messages=_MESSAGES)
    assert tally.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=0, completion_tokens=0, calls=1, unknown_calls=1)
    }


async def test_error_records_nothing_but_earlier_calls_stay() -> None:
    """Si la segunda vuelta falla, la primera ya quedó anotada (el turno degrada igual)."""
    fake = _fake()
    fake.queue_result(_result(prompt=40, completion=4))
    fake.queue_error(LlmUnavailableError("caído"))
    tally = UsageTally()
    client = MeteredClient(fake, tally)
    await client.complete(model=_MODEL, messages=_MESSAGES)
    with pytest.raises(LlmUnavailableError):
        await client.complete(model=_MODEL, messages=_MESSAGES)
    assert tally.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=40, completion_tokens=4, calls=1)
    }


def test_by_model_returns_a_copy() -> None:
    tally = UsageTally()
    tally.add_result(_result())
    tally.by_model()["org/agente"].calls = 99
    assert tally.by_model()["org/agente"].calls == 1


# ---------- stream ----------


async def test_stream_with_usage_chunk() -> None:
    fake = _fake()
    usage = TokenUsage(prompt_tokens=60, completion_tokens=6, model_name="org/agente-v2")
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="Ho"),
            CompletionChunk(delta_text="la", finish_reason="stop"),
            CompletionChunk(delta_text="", usage=usage),
        ]
    )
    tally = UsageTally()
    chunks = await _drain(MeteredClient(fake, tally))
    assert "".join(c.delta_text for c in chunks) == "Hola"
    assert tally.by_model() == {
        "org/agente-v2": ModelUsage(prompt_tokens=60, completion_tokens=6, calls=1)
    }


async def test_stream_without_usage_is_unknown() -> None:
    fake = _fake()
    fake.queue_chunks([CompletionChunk(delta_text="Hola", finish_reason="stop")])
    tally = UsageTally()
    await _drain(MeteredClient(fake, tally))
    assert tally.by_model() == {
        _MODEL: ModelUsage(prompt_tokens=0, completion_tokens=0, calls=1, unknown_calls=1)
    }


@pytest.mark.parametrize("asked", ["vida", "conversacional"])
async def test_a_cut_stream_is_counted_under_the_base_alias(asked: str) -> None:
    """Con un modelo propio del modo, la clave pedida diría si el turno era de salud."""
    fake = FakeLlmClient(models=frozenset({"vida", "conversacional"}))
    fake.queue_chunks([CompletionChunk(delta_text="ho"), LlmUnavailableError("corte")])
    tally = UsageTally()
    client = MeteredClient(fake, tally, base_alias="conversacional")
    with pytest.raises(LlmUnavailableError):
        _ = [chunk async for chunk in client.stream(model=asked, messages=_MESSAGES)]
    assert tally.by_model() == {"conversacional": ModelUsage(calls=1, unknown_calls=1)}


async def test_stream_failing_before_first_chunk_records_nothing() -> None:
    fake = _fake()
    fake.queue_stream_error(LlmUnavailableError("caído"))
    tally = UsageTally()
    with pytest.raises(LlmUnavailableError):
        await _drain(MeteredClient(fake, tally))
    assert tally.by_model() == {}


async def test_stream_abandoned_by_the_consumer_counts_as_unknown() -> None:
    """El consumidor corta después del primer chunk: el proveedor ya respondió."""
    fake = _fake()
    fake.queue_chunks([CompletionChunk(delta_text="Ho"), CompletionChunk(delta_text="la")])
    tally = UsageTally()
    stream = MeteredClient(fake, tally).stream(model=_MODEL, messages=_MESSAGES)
    async for _chunk in stream:
        break
    await stream.aclose()  # type: ignore[attr-defined]
    assert tally.by_model()[_MODEL].unknown_calls == 1


# ---------- a través del ResilientClient ----------


def _resilient(fake: FakeLlmClient) -> ResilientClient:
    return ResilientClient(ClientPool([fake], strategy=FirstHealthy()))


async def test_usage_crosses_the_resilient_client_in_complete() -> None:
    fake = _fake()
    fake.queue_result(_result(prompt=11, completion=2))
    tally = UsageTally()
    await MeteredClient(_resilient(fake), tally).complete(model=_MODEL, messages=_MESSAGES)
    assert tally.by_model()["org/agente"] == ModelUsage(
        prompt_tokens=11, completion_tokens=2, calls=1
    )


async def test_usage_crosses_the_resilient_client_in_stream() -> None:
    fake = _fake()
    usage = TokenUsage(prompt_tokens=9, completion_tokens=1, model_name="org/agente")
    fake.queue_chunks(
        [
            CompletionChunk(delta_text="ok", finish_reason="stop"),
            CompletionChunk(delta_text="", usage=usage),
        ]
    )
    tally = UsageTally()
    chunks = await _drain(MeteredClient(_resilient(fake), tally))
    assert chunks[-1].usage == usage
    assert tally.by_model()["org/agente"] == ModelUsage(
        prompt_tokens=9, completion_tokens=1, calls=1
    )


async def test_resilient_degraded_complete_is_not_counted() -> None:
    """La cadena se agota y el resiliente degrada: ningún proveedor respondió."""
    fake = _fake()
    for _ in range(3):
        fake.queue_error(LlmUnavailableError("caído"))
    resilient = ResilientClient(
        ClientPool([fake], strategy=FirstHealthy()), base_backoff_s=0.0, max_backoff_s=0.0
    )
    tally = UsageTally()
    result = await MeteredClient(resilient, tally).complete(model=_MODEL, messages=_MESSAGES)
    assert result.finish_reason == "degraded"
    assert tally.by_model() == {}


async def test_metered_client_delegates_serves_model_and_health() -> None:
    fake = _fake()
    client = MeteredClient(fake, UsageTally())
    assert client.serves_model(_MODEL) is True
    assert client.serves_model("otro") is False
    assert (await client.health()).healthy is True


# ---------- caché, historial y suma ----------


async def test_cache_split_is_summed_in_complete_and_stream() -> None:
    fake = _fake()
    fake.queue_result(
        CompletionResult(
            text="ok",
            finish_reason="stop",
            prompt_tokens=100,
            completion_tokens=5,
            model_name="org/agente",
            latency_ms=1.0,
            cache_read_tokens=60,
            cache_creation_tokens=30,
        )
    )
    fake.queue_chunks(
        [
            CompletionChunk(
                delta_text="ok",
                finish_reason="stop",
                usage=TokenUsage(
                    prompt_tokens=50,
                    completion_tokens=2,
                    model_name="org/agente",
                    cache_read_tokens=40,
                ),
            )
        ]
    )
    tally = UsageTally()
    client = MeteredClient(fake, tally)

    await client.complete(model=_MODEL, messages=_MESSAGES)
    await _drain(client)

    usage = tally.by_model()["org/agente"]
    assert (usage.cache_read_tokens, usage.cache_write_tokens) == (100, 30)
    assert usage.prompt_tokens == 150


async def test_history_sent_counts_the_first_call_only() -> None:
    fake = _fake()
    fake.queue_result(_result())
    fake.queue_result(_result())
    tally = UsageTally()
    client = MeteredClient(fake, tally)
    first = [
        ChatMessage(role="system", content="s"),
        ChatMessage(role="user", content="a"),
        ChatMessage(role="assistant", content="b"),
        ChatMessage(role="user", content="c"),
    ]

    await client.complete(model=_MODEL, messages=first)
    await client.complete(model=_MODEL, messages=_MESSAGES)

    assert tally.history_sent == 2


def test_merge_adds_every_counter() -> None:
    a = UsageTally()
    a.add_result(_result(prompt=10, completion=1))
    b = UsageTally()
    b.add_result(_result(prompt=5, completion=2))
    b.add_result(_result(model="org/otro", reported=False))

    a.merge(b)

    assert a.by_model() == {
        "org/agente": ModelUsage(prompt_tokens=15, completion_tokens=3, calls=2),
        "org/otro": ModelUsage(calls=1, unknown_calls=1),
    }
