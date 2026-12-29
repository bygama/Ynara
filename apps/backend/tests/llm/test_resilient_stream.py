"""Respaldo del ``ResilientClient`` en ``stream`` antes del primer chunk (ADR-028).

Complementa los tests de streaming de ``test_resilient.py``. Antes de emitir nada, un
candidato se reintenta como en ``complete`` (backoff, o el ``Retry-After`` de un 429 si
conviene esperarlo) y, agotado o ante un error que no se reintenta (credencial
rechazada, 4xx propio), el stream pasa al siguiente; un error del request se propaga sin
probar el respaldo, un corte después del primer chunk se propaga tal cual y, si fallan
todos, sale el error del último. Con todos los breakers abiertos levanta
``LlmTransientError`` sin llamar a nadie. Cada candidato que se prueba resuelve su
breaker una vez, y ``allow()`` no se le pide a uno que no se usa (no se le consume la
prueba HALF_OPEN).

Mismos dobles que el resto de los tests del cliente resiliente: ``FakeLlmClient``
programable, un reloj fake para el breaker y un ``sleep`` fake que anota las esperas.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator

import pytest

from app.llm.clients.circuit import CircuitBreaker, CircuitState
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.resilient import ResilientClient
from app.llm.errors import (
    LlmAuthError,
    LlmBadRequestError,
    LlmError,
    LlmNoCreditError,
    LlmProviderRejectedError,
    LlmRateLimitError,
    LlmTimeoutError,
    LlmTransientError,
    LlmUnavailableError,
)
from app.llm.schemas import ChatMessage, CompletionChunk, ModelHealth

_MODEL = "agente"
_ATTEMPTS = 3


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class _FakeSleep:
    """``sleep`` async fake: anota cada espera, no duerme."""

    def __init__(self) -> None:
        self.delays: list[float] = []

    async def __call__(self, delay: float) -> None:
        self.delays.append(delay)


class _NamedFake(FakeLlmClient):
    """``FakeLlmClient`` con ``name``, como ``OpenAICompatClient``."""

    def __init__(self, name: str) -> None:
        super().__init__(models=frozenset({_MODEL}))
        self.name = name


class _FailsMidStream:
    """Cliente cuyo stream emite un chunk y después se corta."""

    def __init__(self) -> None:
        self.stream_calls = 0

    def serves_model(self, model: str) -> bool:
        return model == _MODEL

    async def stream(self, **_kwargs: object) -> AsyncIterator[CompletionChunk]:
        self.stream_calls += 1
        yield CompletionChunk(delta_text="Hola")
        raise LlmUnavailableError("transport error")

    async def health(self) -> ModelHealth:
        return ModelHealth(model_name=_MODEL, healthy=True)


def _fake() -> FakeLlmClient:
    return FakeLlmClient(models=frozenset({_MODEL}))


def _resilient(
    clients: list[object],
    *,
    breaker_clock: _Clock | None = None,
    sleep: _FakeSleep | None = None,
) -> ResilientClient:
    return ResilientClient(
        ClientPool(list(clients), FirstHealthy()),  # type: ignore[arg-type]
        max_attempts=_ATTEMPTS,
        sleep=sleep or _FakeSleep(),
        clock=_Clock(),
        breaker_factory=lambda: CircuitBreaker(
            failure_threshold=1, recovery_timeout_s=30.0, clock=breaker_clock or _Clock()
        ),
    )


def _queue_errors(client: FakeLlmClient, error: LlmError, times: int) -> None:
    for _ in range(times):
        client.queue_stream_error(error)


def _state(resilient: ResilientClient, client: object) -> CircuitState:
    return resilient._breakers[id(client)].state


async def _stream_text(resilient: ResilientClient) -> str:
    messages = [ChatMessage(role="user", content="x")]
    chunks = [c async for c in resilient.stream(model=_MODEL, messages=messages)]
    return "".join(c.delta_text for c in chunks)


# ---------- respaldo antes del primer chunk ----------


@pytest.mark.parametrize(
    ("error", "primary_calls", "primary_state"),
    [
        # Una caída se reintenta hasta agotar los intentos.
        (LlmTimeoutError("timeout HTTP"), _ATTEMPTS, CircuitState.OPEN),
        (LlmUnavailableError("HTTP 503"), _ATTEMPTS, CircuitState.OPEN),
        # Un rechazo del proveedor no cambia entre intentos: directo al respaldo.
        (LlmAuthError("HTTP 401"), 1, CircuitState.CLOSED),
        (LlmProviderRejectedError("HTTP 404"), 1, CircuitState.CLOSED),
        (LlmNoCreditError("HTTP 400"), 1, CircuitState.CLOSED),
        # Con respaldo, un 429 sin Retry-After o con uno largo no se espera.
        (LlmRateLimitError("HTTP 429"), 1, CircuitState.CLOSED),
        (LlmRateLimitError("HTTP 429", retry_after_s=30.0), 1, CircuitState.CLOSED),
    ],
)
async def test_stream_uses_secondary_when_primary_fails_before_first_chunk(
    error: LlmError, primary_calls: int, primary_state: CircuitState
) -> None:
    primary, secondary = _fake(), _fake()
    _queue_errors(primary, error, primary_calls)
    secondary.queue_chunks([CompletionChunk(delta_text="desde el respaldo")])
    resilient = _resilient([primary, secondary])

    assert await _stream_text(resilient) == "desde el respaldo"
    assert len(primary.stream_calls) == primary_calls
    assert _state(resilient, primary) is primary_state  # solo una caída lo abre
    assert _state(resilient, secondary) is CircuitState.CLOSED


async def test_stream_failover_is_logged_without_content(caplog: pytest.LogCaptureFixture) -> None:
    primary, secondary = _NamedFake("principal"), _fake()
    _queue_errors(primary, LlmUnavailableError("HTTP 503"), _ATTEMPTS)
    secondary.queue_chunks([CompletionChunk(delta_text="ok")])
    resilient = _resilient([primary, secondary])

    with caplog.at_level(logging.WARNING, logger="app.llm.clients.resilient"):
        assert await _stream_text(resilient) == "ok"

    assert "llm: candidato principal descartado (LlmUnavailableError)" in caplog.messages


async def test_stream_request_error_is_not_sent_to_secondary() -> None:
    primary, secondary = _fake(), _fake()
    primary.queue_stream_error(LlmBadRequestError("HTTP 400"))
    resilient = _resilient([primary, secondary])

    with pytest.raises(LlmBadRequestError):
        await _stream_text(resilient)

    assert secondary.stream_calls == []
    assert _state(resilient, primary) is CircuitState.CLOSED


async def test_stream_raises_last_error_when_every_candidate_fails() -> None:
    primary, secondary = _fake(), _fake()
    _queue_errors(primary, LlmUnavailableError("HTTP 503"), _ATTEMPTS)
    secondary.queue_stream_error(LlmAuthError("HTTP 401"))
    resilient = _resilient([primary, secondary])

    with pytest.raises(LlmAuthError):
        await _stream_text(resilient)

    assert _state(resilient, primary) is CircuitState.OPEN
    assert _state(resilient, secondary) is CircuitState.CLOSED


# ---------- después del primer chunk no hay respaldo ----------


async def test_stream_cut_after_first_chunk_is_raised_without_secondary() -> None:
    primary, secondary = _FailsMidStream(), _fake()
    resilient = _resilient([primary, secondary])
    received: list[str] = []

    with pytest.raises(LlmUnavailableError):
        async for chunk in resilient.stream(
            model=_MODEL, messages=[ChatMessage(role="user", content="x")]
        ):
            received.append(chunk.delta_text)

    assert received == ["Hola"]
    assert secondary.stream_calls == []
    assert _state(resilient, primary) is CircuitState.OPEN


# ---------- breakers de los candidatos que no se usan ----------


async def test_stream_does_not_take_the_probe_of_an_unused_secondary() -> None:
    primary, secondary = _fake(), _fake()
    breaker_clock = _Clock()
    resilient = _resilient([primary, secondary], breaker_clock=breaker_clock)
    resilient._breakers[id(secondary)].record_failure()  # umbral 1: abre
    breaker_clock.now = 30.0  # ventana de recovery: el respaldo admitiría una prueba
    primary.queue_chunks([CompletionChunk(delta_text="principal")])

    assert await _stream_text(resilient) == "principal"
    assert _state(resilient, secondary) is CircuitState.OPEN  # la prueba sigue libre
    assert resilient._breakers[id(secondary)].would_allow()


async def test_stream_does_not_retry_open_primary_after_secondary_fails() -> None:
    """Un candidato con el breaker abierto no se prueba, aunque el resto falle."""
    primary, secondary = _fake(), _fake()
    resilient = _resilient([primary, secondary])
    resilient._breakers[id(primary)].record_failure()  # umbral 1: abre
    _queue_errors(secondary, LlmUnavailableError("HTTP 503"), _ATTEMPTS)

    with pytest.raises(LlmUnavailableError):
        await _stream_text(resilient)

    assert primary.stream_calls == []


async def test_stream_with_every_breaker_open_raises_without_calling() -> None:
    """Sin candidato disponible, el caller degrada al instante (no espera un timeout)."""
    primary, secondary = _fake(), _fake()
    resilient = _resilient([primary, secondary])
    resilient._breakers[id(primary)].record_failure()  # umbral 1: abre
    resilient._breakers[id(secondary)].record_failure()

    with pytest.raises(LlmTransientError):
        await _stream_text(resilient)

    assert primary.stream_calls == []
    assert secondary.stream_calls == []
    assert _state(resilient, primary) is CircuitState.OPEN
    assert _state(resilient, secondary) is CircuitState.OPEN


# ---------- reintentos del mismo candidato antes del primer chunk ----------


async def test_stream_waits_a_short_retry_after_and_retries_the_same_provider() -> None:
    client = _fake()
    client.queue_stream_error(LlmRateLimitError("HTTP 429", retry_after_s=1.0))
    client.queue_chunks([CompletionChunk(delta_text="ok")])
    sleep = _FakeSleep()
    resilient = _resilient([client], sleep=sleep)

    assert await _stream_text(resilient) == "ok"
    assert sleep.delays == [1.0]
    assert len(client.stream_calls) == 2
    assert _state(resilient, client) is CircuitState.CLOSED


async def test_stream_retry_that_succeeds_after_a_crash_closes_the_breaker() -> None:
    """El breaker se resuelve una vez por candidato: si al final dio el stream, éxito."""
    client = _fake()
    client.queue_stream_error(LlmTimeoutError("timeout HTTP"))
    client.queue_chunks([CompletionChunk(delta_text="ok")])
    sleep = _FakeSleep()
    resilient = _resilient([client], sleep=sleep)  # umbral 1: una falla lo abriría

    assert await _stream_text(resilient) == "ok"
    assert len(sleep.delays) == 1  # un backoff entre los dos intentos
    assert _state(resilient, client) is CircuitState.CLOSED


async def test_stream_gives_up_on_a_single_provider_after_its_attempts() -> None:
    client = _fake()
    _queue_errors(client, LlmUnavailableError("HTTP 503"), _ATTEMPTS)
    sleep = _FakeSleep()
    resilient = _resilient([client], sleep=sleep)

    with pytest.raises(LlmUnavailableError):
        await _stream_text(resilient)

    assert len(client.stream_calls) == _ATTEMPTS
    assert len(sleep.delays) == _ATTEMPTS - 1  # sin espera después del último
    assert _state(resilient, client) is CircuitState.OPEN
