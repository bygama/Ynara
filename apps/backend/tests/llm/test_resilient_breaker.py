"""Qué le hace el ``ResilientClient`` al circuit breaker de cada candidato.

Complementa ``test_resilient.py`` y ``test_resilient_policy.py`` con el estado del
breaker después de cada camino de ``complete()``: un candidato que termina respondiendo
cierra el breaker aunque un intento anterior haya sido una caída, también cuando es la
prueba HALF_OPEN, y varios requests que responden en el reintento no lo abren.

Mismos dobles que el resto de los tests del cliente resiliente: ``FakeLlmClient``
programable, ``sleep`` y ``clock`` fakes.
"""

from __future__ import annotations

import asyncio

import pytest

from app.llm.clients.circuit import CircuitBreaker, CircuitState
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.resilient import ResilientClient
from app.llm.errors import LlmTimeoutError, LlmUnavailableError
from app.llm.schemas import ChatMessage, CompletionChunk, CompletionResult

_MODEL = "agente"


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


async def _no_sleep(_delay: float) -> None:
    return None


def _result(text: str = "ok") -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="stop",
        prompt_tokens=1,
        completion_tokens=1,
        model_name=_MODEL,
        latency_ms=0.0,
    )


def _fake() -> FakeLlmClient:
    return FakeLlmClient(models=frozenset({_MODEL}))


def _resilient(
    clients: list[FakeLlmClient],
    *,
    breaker_factory: object | None = None,
    max_attempts: int = 3,
) -> ResilientClient:
    kwargs: dict[str, object] = {"max_attempts": max_attempts, "sleep": _no_sleep}
    if breaker_factory is not None:
        kwargs["breaker_factory"] = breaker_factory
    return ResilientClient(ClientPool(list(clients), FirstHealthy()), **kwargs)  # type: ignore[arg-type]


def _state(resilient: ResilientClient, client: object) -> CircuitState:
    return resilient._breakers[id(client)].state


async def _complete(resilient: ResilientClient) -> CompletionResult:
    return await resilient.complete(model=_MODEL, messages=[ChatMessage(role="user", content="x")])


# ---------- un candidato que termina respondiendo cierra el breaker ----------


async def test_success_after_outage_closes_breaker() -> None:
    """Con umbral 1, contar la caída previa al éxito lo dejaría abierto."""
    primary = _fake()
    primary.queue_error(LlmTimeoutError("timeout HTTP"))
    primary.queue_result(_result("recuperado"))
    resilient = _resilient(
        [primary],
        breaker_factory=lambda: CircuitBreaker(failure_threshold=1, recovery_timeout_s=30.0),
    )

    result = await _complete(resilient)

    assert result.text == "recuperado"
    assert _state(resilient, primary) is CircuitState.CLOSED


async def test_half_open_probe_answering_on_retry_closes_breaker() -> None:
    primary = _fake()
    clock = _Clock()
    resilient = _resilient(
        [primary],
        breaker_factory=lambda: CircuitBreaker(
            failure_threshold=1, recovery_timeout_s=30.0, clock=clock
        ),
    )
    for _ in range(3):
        primary.queue_error(LlmTimeoutError("timeout HTTP"))
    assert (await _complete(resilient)).finish_reason == "degraded"
    assert _state(resilient, primary) is CircuitState.OPEN

    clock.now = 30.0  # ventana de recovery: entra una prueba
    primary.queue_error(LlmUnavailableError("HTTP 503"))
    primary.queue_result(_result("de vuelta"))
    assert (await _complete(resilient)).text == "de vuelta"
    assert _state(resilient, primary) is CircuitState.CLOSED

    primary.queue_result(_result("sigue"))
    assert (await _complete(resilient)).text == "sigue"  # no quedó salteado


async def test_requests_answered_on_retry_never_open_breaker() -> None:
    """Con el umbral por default (5), seis requests que responden en el reintento."""
    primary, secondary = _fake(), _fake()
    resilient = _resilient([primary, secondary])

    for _ in range(6):
        primary.queue_error(LlmUnavailableError("HTTP 503"))
        primary.queue_result(_result("principal"))
        assert (await _complete(resilient)).text == "principal"

    assert _state(resilient, primary) is CircuitState.CLOSED
    assert secondary.complete_calls == []


async def test_cancelled_half_open_probe_in_complete_does_not_wedge_breaker() -> None:
    """Cancelar un complete() en HALF_OPEN libera la prueba para el siguiente request (#14)."""
    primary = _fake()
    clock = _Clock()
    resilient = _resilient(
        [primary],
        max_attempts=1,
        breaker_factory=lambda: CircuitBreaker(
            failure_threshold=1, recovery_timeout_s=30.0, clock=clock
        ),
    )
    primary.queue_error(LlmTimeoutError("timeout HTTP"))
    assert (await _complete(resilient)).finish_reason == "degraded"
    assert _state(resilient, primary) is CircuitState.OPEN

    clock.now = 30.0
    primary.queue_error(asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        await _complete(resilient)

    # El breaker sigue en HALF_OPEN pero con la prueba liberada: el proximo entra y cierra.
    assert _state(resilient, primary) is CircuitState.HALF_OPEN
    primary.queue_result(_result("volvio"))
    assert (await _complete(resilient)).text == "volvio"
    assert _state(resilient, primary) is CircuitState.CLOSED


async def test_cancelled_half_open_probe_in_stream_does_not_wedge_breaker() -> None:
    """Cancelar un stream() en HALF_OPEN libera la prueba para el siguiente request (#14)."""
    primary = _fake()
    clock = _Clock()
    resilient = _resilient(
        [primary],
        max_attempts=1,
        breaker_factory=lambda: CircuitBreaker(
            failure_threshold=1, recovery_timeout_s=30.0, clock=clock
        ),
    )
    primary.queue_error(LlmTimeoutError("timeout HTTP"))
    assert (await _complete(resilient)).finish_reason == "degraded"
    assert _state(resilient, primary) is CircuitState.OPEN

    clock.now = 30.0
    primary.queue_stream_error(asyncio.CancelledError())
    with pytest.raises(asyncio.CancelledError):
        async for _ in resilient.stream(
            model=_MODEL, messages=[ChatMessage(role="user", content="x")]
        ):
            pass

    assert _state(resilient, primary) is CircuitState.HALF_OPEN
    primary.queue_chunks([CompletionChunk(delta_text="ok", finish_reason="stop")])
    chunks = [
        c
        async for c in resilient.stream(
            model=_MODEL, messages=[ChatMessage(role="user", content="x")]
        )
    ]
    assert "".join(c.delta_text for c in chunks) == "ok"
    assert _state(resilient, primary) is CircuitState.CLOSED


# ---------- un tope corto del que llama (``budget_s``) ----------


class _Hanging:
    """Un proveedor colgado, con un modelo propio para ``vida`` (ADR-044 D7)."""

    def __init__(self) -> None:
        self.calls = 0

    def serves_model(self, _model: str) -> bool:
        return True

    def model_id(self, model: str) -> str:
        return "chico" if model == "vida" else "grande"

    async def complete(self, **_kwargs: object) -> CompletionResult:
        self.calls += 1
        await asyncio.sleep(60)
        return _result()


async def _short(
    resilient: ResilientClient, model: str, timeout_s: float | None
) -> CompletionResult:
    message = ChatMessage(role="user", content="x")
    return await resilient.complete(
        model=model, messages=[message], timeout_s=timeout_s, budget_s=0.02
    )


@pytest.mark.parametrize(
    ("model", "timeout_s", "opens"),
    [
        ("vida", 0.02, True),
        # El breaker que comparten los alias base: un tope corto no lo abre, cortaría el chat.
        ("agente", 0.02, False),
        # Lo que queda de un turno sí cuenta, como el presupuesto entero.
        ("agente", None, True),
    ],
)
async def test_which_cuts_open_the_breaker(
    model: str, timeout_s: float | None, opens: bool
) -> None:
    hanging = _Hanging()
    resilient = _resilient([hanging])  # type: ignore[list-item]

    for _ in range(6):
        assert (await _short(resilient, model, timeout_s)).finish_reason == "degraded"

    assert hanging.calls == (5 if opens else 6)
    state = resilient._breaker(hanging, model).state  # type: ignore[arg-type]
    assert state is (CircuitState.OPEN if opens else CircuitState.CLOSED)


async def test_a_real_cancellation_does_not_count() -> None:
    hanging = _Hanging()
    resilient = _resilient([hanging])  # type: ignore[list-item]
    message = ChatMessage(role="user", content="x")

    for _ in range(6):
        task = asyncio.create_task(
            resilient.complete(model="vida", messages=[message], budget_s=60)
        )
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert hanging.calls == 6
    breaker = resilient._breaker(hanging, "vida")  # type: ignore[arg-type]
    assert breaker.state is CircuitState.CLOSED
