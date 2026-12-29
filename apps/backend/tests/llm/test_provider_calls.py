"""Último resultado real de cada proveedor (``provider_calls``), sin red ni Redis.

Cubre la clasificación del error, el registro en un Redis de mentira (cada cuánto se
escribe el ok, TTL, fail-open con Redis caído o colgado, cierre), la lectura del panel y
qué le avisa el ``ResilientClient`` al registro, completando y en streaming.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest

from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.provider_calls import (
    LastCall,
    ProviderErrorKind,
    RedisProviderCallRecorder,
    error_kind,
    read_last_calls,
)
from app.llm.clients.resilient import ResilientClient
from app.llm.errors import (
    LlmAuthError,
    LlmBadRequestError,
    LlmContextOverflowError,
    LlmError,
    LlmNoCreditError,
    LlmOverloadedError,
    LlmProviderRejectedError,
    LlmRateLimitError,
    LlmSpendLimitError,
    LlmTimeoutError,
    LlmTransientError,
    LlmUnavailableError,
)
from app.llm.schemas import ChatMessage, CompletionChunk, CompletionResult, ModelHealth

_MODEL = "agente"
_NOW = datetime(2026, 12, 29, 15, 0, tzinfo=UTC)
_WEEK_S = 7 * 24 * 60 * 60


class _Clock:
    """Reloj monotónico y de pared a la vez: avanzan juntos."""

    def __init__(self) -> None:
        self.elapsed = 0.0

    def monotonic(self) -> float:
        return self.elapsed

    def now(self) -> datetime:
        return _NOW + timedelta(seconds=self.elapsed)


class _FakeRedis:
    """Lo que usa el registro de ``redis.asyncio``: ``set`` con TTL, ``mget`` y ``aclose``."""

    def __init__(self) -> None:
        self.data: dict[str, bytes] = {}
        self.writes: list[tuple[str, int]] = []
        self.closed = False

    async def set(self, key: str, value: str, *, ex: int) -> None:
        self.data[key] = value.encode()
        self.writes.append((key, ex))

    async def mget(self, keys: list[str]) -> list[bytes | None]:
        return [self.data.get(key) for key in keys]

    async def aclose(self) -> None:
        self.closed = True


class _BrokenRedis(_FakeRedis):
    async def set(self, key: str, value: str, *, ex: int) -> None:
        raise ConnectionError("redis://usuario:clave@host caido")

    async def mget(self, keys: list[str]) -> list[bytes | None]:
        raise ConnectionError("redis://usuario:clave@host caido")


class _HungRedis(_FakeRedis):
    async def set(self, key: str, value: str, *, ex: int) -> None:
        await asyncio.Event().wait()


def _recorder(
    redis: _FakeRedis, clock: _Clock | None = None, **kwargs: object
) -> RedisProviderCallRecorder:
    clock = clock or _Clock()
    return RedisProviderCallRecorder(
        redis,  # type: ignore[arg-type]
        clock=clock.monotonic,
        now=clock.now,
        last_ok={},
        **kwargs,  # type: ignore[arg-type]
    )


async def _read(redis: _FakeRedis, name: str = "principal") -> LastCall | None:
    return (await read_last_calls(redis, [name])).get(name)  # type: ignore[arg-type]


# ---------- clasificación ----------


@pytest.mark.parametrize(
    ("error", "kind"),
    [
        (LlmNoCreditError(), "no_credit"),
        (LlmSpendLimitError(), "no_credit"),
        (LlmAuthError(), "auth"),
        (LlmRateLimitError(), "rate_limit"),
        (LlmOverloadedError(), "rate_limit"),
        (LlmTimeoutError(), "unavailable"),
        (LlmUnavailableError(), "unavailable"),
        (LlmProviderRejectedError(), "other"),
        (LlmTransientError(), "other"),
        (LlmError(), "other"),
    ],
)
def test_error_kind(error: LlmError, kind: str) -> None:
    assert error_kind(error) == kind


# ---------- escritura ----------


async def test_ok_and_error_are_kept_side_by_side_with_a_ttl() -> None:
    redis, clock = _FakeRedis(), _Clock()
    recorder = _recorder(redis, clock)

    recorder.ok("principal")
    clock.elapsed = 5
    recorder.error("principal", LlmNoCreditError("HTTP 400"))
    await recorder.aclose()

    assert await _read(redis) == LastCall(
        last_ok_at=_NOW,
        last_error_at=_NOW + timedelta(seconds=5),
        last_error_kind=ProviderErrorKind.NO_CREDIT,
    )
    assert [ttl for _, ttl in redis.writes] == [_WEEK_S, _WEEK_S]


async def test_ok_is_written_every_five_seconds_per_provider() -> None:
    redis, clock = _FakeRedis(), _Clock()
    recorder = _recorder(redis, clock)

    for elapsed in (0, 2, 4.9, 5, 6):
        clock.elapsed = elapsed
        recorder.ok("principal")
    recorder.ok("respaldo")
    await recorder.aclose()

    assert len(redis.writes) == 3
    call = await _read(redis)
    assert call is not None
    assert call.last_ok_at == _NOW + timedelta(seconds=5)


async def test_errors_are_always_written_and_the_next_ok_too() -> None:
    redis, clock = _FakeRedis(), _Clock()
    recorder = _recorder(redis, clock)

    recorder.ok("principal")
    recorder.error("principal", LlmUnavailableError())
    recorder.error("principal", LlmUnavailableError())
    clock.elapsed = 1
    recorder.ok("principal")
    await recorder.aclose()

    assert len(redis.writes) == 4
    call = await _read(redis)
    assert call is not None
    assert call.last_ok_at == _NOW + timedelta(seconds=1)


async def test_the_ok_interval_is_shared_by_the_recorders_of_the_process() -> None:
    """El worker de Celery arma un registro por task: el intervalo se cuenta por proceso."""
    redis, clock = _FakeRedis(), _Clock()
    shared: dict[str, float] = {}
    for _ in range(3):
        recorder = RedisProviderCallRecorder(
            redis,  # type: ignore[arg-type]
            clock=clock.monotonic,
            now=clock.now,
            last_ok=shared,
        )
        recorder.ok("principal")
        await recorder.aclose()

    assert len(redis.writes) == 1


async def test_a_broken_redis_only_logs_the_exception_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    recorder = _recorder(_BrokenRedis())
    with caplog.at_level(logging.WARNING):
        recorder.error("principal", LlmAuthError())
        await recorder.aclose()

    assert "ConnectionError" in caplog.text
    assert "clave" not in caplog.text


async def test_a_hung_redis_does_not_hold_the_call_nor_the_close() -> None:
    recorder = _recorder(_HungRedis(), timeout_s=0.01)
    # Sincrónico: quien avisa no espera nada.
    recorder.ok("principal")
    async with asyncio.timeout(5):
        await recorder.aclose()


@pytest.mark.parametrize("owns_redis", [True, False])
async def test_close_only_closes_its_own_redis(owns_redis: bool) -> None:
    redis = _FakeRedis()
    await _recorder(redis, owns_redis=owns_redis).aclose()
    assert redis.closed is owns_redis


# ---------- lectura ----------


async def test_read_without_redis_or_with_a_broken_one_is_empty() -> None:
    assert await read_last_calls(None, ["principal"]) == {}
    assert await _read(_BrokenRedis()) is None
    assert await _read(_FakeRedis()) is None


@pytest.mark.parametrize(
    "raw", [b"", b"no_credit", b"no_credit ayer", b"raro 2026-12-29T15:00:00+00:00", b"\xff\xfe"]
)
async def test_an_unreadable_record_is_ignored(raw: bytes) -> None:
    redis = _FakeRedis()
    redis.data["llm:provider_last_error:principal"] = raw
    redis.data["llm:provider_last_ok:principal"] = b"2026-12-29T15:00:00"  # sin zona
    assert await _read(redis) is None


# ---------- qué avisa el ResilientClient ----------


class _SpyRecorder:
    """Anota los avisos: ``(proveedor, "ok")`` o ``(proveedor, <clase del error>)``."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.closed = False

    def ok(self, provider: str) -> None:
        self.calls.append((provider, "ok"))

    def error(self, provider: str, exc: LlmError) -> None:
        self.calls.append((provider, type(exc).__name__))

    async def aclose(self) -> None:
        self.closed = True


class _NamedFake(FakeLlmClient):
    def __init__(self, name: str) -> None:
        super().__init__(models=frozenset({_MODEL}))
        self.name = name


class _SlowClient:
    """Tarda más que el presupuesto."""

    name = "lento"

    def serves_model(self, model: str) -> bool:
        return model == _MODEL

    async def complete(self, **_kwargs: object) -> CompletionResult:
        await asyncio.Event().wait()
        raise AssertionError("no llega")

    async def stream(self, **_kwargs: object) -> AsyncIterator[CompletionChunk]:
        raise AssertionError("no se usa")
        yield

    async def health(self) -> ModelHealth:
        return ModelHealth(model_name=self.name, healthy=True)


async def _no_sleep(_delay: float) -> None:
    return None


def _resilient(
    *clients: object, spy: _SpyRecorder, total_budget_s: float = 30.0
) -> ResilientClient:
    return ResilientClient(
        ClientPool(list(clients), FirstHealthy()),  # type: ignore[arg-type]
        max_attempts=2,
        sleep=_no_sleep,
        total_budget_s=total_budget_s,
        recorder=spy,
    )


def _result() -> CompletionResult:
    return CompletionResult(
        text="ok",
        finish_reason="stop",
        prompt_tokens=1,
        completion_tokens=1,
        model_name=_MODEL,
        latency_ms=0.0,
    )


_MESSAGES = [ChatMessage(role="user", content="x")]


async def _drain(resilient: ResilientClient) -> None:
    async for _ in resilient.stream(model=_MODEL, messages=_MESSAGES):
        pass


async def test_complete_reports_the_error_and_the_fallback_ok() -> None:
    spy, primary, backup = _SpyRecorder(), _NamedFake("principal"), _NamedFake("respaldo")
    primary.queue_error(LlmNoCreditError("HTTP 400"))
    backup.queue_result(_result())
    resilient = _resilient(primary, backup, spy=spy)

    result = await resilient.complete(model=_MODEL, messages=_MESSAGES)
    await resilient.aclose()

    assert result.text == "ok"
    assert spy.calls == [("principal", "LlmNoCreditError"), ("respaldo", "ok")]
    assert spy.closed


@pytest.mark.parametrize("error", [LlmBadRequestError("HTTP 400"), LlmContextOverflowError()])
async def test_request_errors_are_not_reported(error: LlmError) -> None:
    spy, client = _SpyRecorder(), _NamedFake("principal")
    client.queue_error(error)
    client.queue_stream_error(error)
    resilient = _resilient(client, spy=spy)

    with pytest.raises(LlmBadRequestError):
        await resilient.complete(model=_MODEL, messages=_MESSAGES)
    with pytest.raises(LlmBadRequestError):
        await _drain(resilient)

    assert spy.calls == []


async def test_a_request_cut_by_the_budget_is_reported_as_a_timeout() -> None:
    spy = _SpyRecorder()
    result = await _resilient(_SlowClient(), spy=spy, total_budget_s=0.01).complete(
        model=_MODEL, messages=_MESSAGES
    )
    assert result.finish_reason == "degraded"
    assert spy.calls == [("lento", "LlmTimeoutError")]


async def test_stream_reports_the_error_and_the_fallback_ok() -> None:
    spy, primary, backup = _SpyRecorder(), _NamedFake("principal"), _NamedFake("respaldo")
    primary.queue_stream_error(LlmNoCreditError("HTTP 400"))
    backup.queue_chunks([CompletionChunk(delta_text="hola")])

    await _drain(_resilient(primary, backup, spy=spy))

    assert spy.calls == [("principal", "LlmNoCreditError"), ("respaldo", "ok")]


async def test_a_stream_cut_halfway_is_reported() -> None:
    spy, client = _SpyRecorder(), _NamedFake("principal")
    client.queue_chunks([CompletionChunk(delta_text="hola"), LlmUnavailableError()])

    with pytest.raises(LlmUnavailableError):
        await _drain(_resilient(client, spy=spy))

    assert spy.calls == [("principal", "LlmUnavailableError")]


async def test_a_stream_dropped_by_the_reader_is_not_reported() -> None:
    spy, client = _SpyRecorder(), _NamedFake("principal")
    client.queue_chunks([CompletionChunk(delta_text="hola"), CompletionChunk(delta_text="!")])
    stream = _resilient(client, spy=spy).stream(model=_MODEL, messages=_MESSAGES)

    await anext(stream)
    await stream.aclose()  # type: ignore[attr-defined]

    assert spy.calls == []
