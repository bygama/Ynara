"""Tramos del turno para la traza (``app/llm/turn_phases.py``).

Los llenan el ``ResilientClient`` (intentos y primer chunk de cada llamada, y el
``prep_ms`` de la primera) y el embedding del mensaje (``_TurnQueryEmbedder``). Fuera de
un turno, o con el registro en pausa (el clasificador), no se anota nada. Cada reintento
del ``ResilientClient`` deja un ``logger.info`` con el tipo de error y la espera, sin el
texto del proveedor (regla #4a).
"""

from __future__ import annotations

import asyncio
import logging

import pytest

from app.llm.clients.circuit import CircuitBreaker
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.resilient import ResilientClient
from app.llm.context import _TurnQueryEmbedder
from app.llm.errors import LlmTimeoutError, LlmUnavailableError
from app.llm.schemas import ChatMessage, CompletionChunk, CompletionResult, ModelHealth, TokenUsage
from app.llm.turn_phases import current_turn_phases, paused_turn_phases, turn_phases

_MODEL = "agente"
_MESSAGES = [ChatMessage(role="user", content="x")]
# Texto que podría traer un error del proveedor: nunca va al log.
_PROVIDER_TEXT = "detalle del proveedor con Café con Lucía"


async def _no_sleep(_delay: float) -> None:
    return None


def _fake() -> FakeLlmClient:
    return FakeLlmClient(models=frozenset({_MODEL}))


def _resilient(client: FakeLlmClient) -> ResilientClient:
    return ResilientClient(
        ClientPool([client], FirstHealthy()),
        max_attempts=3,
        sleep=_no_sleep,
        breaker_factory=lambda: CircuitBreaker(failure_threshold=5, recovery_timeout_s=30.0),
    )


async def _drain(resilient: ResilientClient) -> None:
    async for _chunk in resilient.stream(model=_MODEL, messages=_MESSAGES):
        pass


@pytest.fixture(autouse=True)
def _enabled_logger(monkeypatch: pytest.MonkeyPatch) -> None:
    # El ``fileConfig`` de alembic (tests de migraciones) deshabilita los loggers existentes.
    monkeypatch.setattr(logging.getLogger("app.llm.clients.resilient"), "disabled", False)


async def test_stream_call_records_attempts_first_chunk_and_prep() -> None:
    client = _fake()
    client.queue_stream_error(LlmUnavailableError(_PROVIDER_TEXT))
    client.queue_chunks([CompletionChunk(delta_text="hola")])

    with turn_phases() as phases:
        await _drain(_resilient(client))

    assert phases.prep_ms is not None
    [call] = phases.llm_calls
    assert call.attempts == 2
    assert call.first_chunk_ms is not None


async def test_first_chunk_ignores_chunks_without_content() -> None:
    """Un chunk de solo uso o cierre no es el primer chunk: no hay contenido todavía."""
    client = _fake()
    usage = TokenUsage(prompt_tokens=1, completion_tokens=1, model_name=_MODEL)
    client.queue_chunks([CompletionChunk(delta_text="", finish_reason="stop", usage=usage)])

    with turn_phases() as phases:
        await _drain(_resilient(client))

    [call] = phases.llm_calls
    assert (call.attempts, call.first_chunk_ms) == (1, None)


async def test_complete_call_records_attempts_without_first_chunk() -> None:
    client = _fake()
    client.queue_error(LlmTimeoutError(_PROVIDER_TEXT))
    client.queue_result(
        CompletionResult(
            text="ok",
            finish_reason="stop",
            prompt_tokens=1,
            completion_tokens=1,
            model_name=_MODEL,
            latency_ms=1.0,
        )
    )

    with turn_phases() as phases:
        await _resilient(client).complete(model=_MODEL, messages=_MESSAGES)

    [call] = phases.llm_calls
    assert (call.attempts, call.first_chunk_ms) == (2, None)


async def test_each_call_is_its_own_entry_and_prep_is_the_first() -> None:
    client = _fake()
    client.queue_chunks([CompletionChunk(delta_text="uno")])
    client.queue_chunks([CompletionChunk(delta_text="dos")])
    resilient = _resilient(client)

    with turn_phases() as phases:
        await _drain(resilient)
        prep = phases.prep_ms
        await _drain(resilient)

    assert [call.attempts for call in phases.llm_calls] == [1, 1]
    assert phases.prep_ms == prep


async def test_paused_calls_are_not_turn_calls() -> None:
    """Lo que corre en pausa (el clasificador) no cuenta ni cierra ``prep_ms``."""
    client = _fake()
    client.queue_chunks([CompletionChunk(delta_text="productividad")])

    with turn_phases() as phases:
        with paused_turn_phases():
            assert current_turn_phases() is None
            await _drain(_resilient(client))
        assert current_turn_phases() is phases

    assert phases.llm_calls == []
    assert phases.prep_ms is None


async def test_outside_a_turn_nothing_is_recorded() -> None:
    client = _fake()
    client.queue_chunks([CompletionChunk(delta_text="hola")])

    await _drain(_resilient(client))

    assert current_turn_phases() is None


@pytest.mark.parametrize("streamed", [True, False])
async def test_each_retry_is_logged_with_type_and_wait_only(
    caplog: pytest.LogCaptureFixture, streamed: bool
) -> None:
    client = _fake()
    if streamed:
        client.queue_stream_error(LlmUnavailableError(_PROVIDER_TEXT))
        client.queue_chunks([CompletionChunk(delta_text="hola")])
    else:
        client.queue_error(LlmUnavailableError(_PROVIDER_TEXT))
        client.queue_result(
            CompletionResult(
                text="ok",
                finish_reason="stop",
                prompt_tokens=1,
                completion_tokens=1,
                model_name=_MODEL,
                latency_ms=1.0,
            )
        )
    resilient = _resilient(client)

    with caplog.at_level(logging.INFO, logger="app.llm.clients.resilient"):
        if streamed:
            await _drain(resilient)
        else:
            await resilient.complete(model=_MODEL, messages=_MESSAGES)

    [record] = [r for r in caplog.records if "reintento" in r.getMessage()]
    message = record.getMessage()
    assert record.levelno == logging.INFO
    assert "LlmUnavailableError" in message
    assert "intento 1" in message
    assert "espera" in message
    assert _PROVIDER_TEXT not in message


# ---------- embedding del mensaje ----------


class _FailingEmbedder:
    def __init__(self, error: BaseException) -> None:
        self._error = error

    async def embed(self, texts: list[str]) -> list[list[float]]:
        raise self._error

    async def health(self) -> ModelHealth:
        return ModelHealth(model_name="emb", healthy=True)


class _HangingEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        await asyncio.Event().wait()
        return []

    async def health(self) -> ModelHealth:
        return ModelHealth(model_name="emb", healthy=True)


async def test_prefetch_records_the_embedding_time() -> None:
    with turn_phases() as phases:
        embedder = _TurnQueryEmbedder(FakeEmbeddingClient())
        await embedder.prefetch("hola")

    assert phases.embed_status == "ok"
    assert phases.embed_ms is not None


@pytest.mark.parametrize(
    ("error", "status"),
    [(LlmTimeoutError("timeout HTTP"), "timeout"), (LlmUnavailableError("HTTP 503"), "error")],
)
async def test_prefetch_records_a_failed_embedding(error: Exception, status: str) -> None:
    with turn_phases() as phases:
        task = _TurnQueryEmbedder(_FailingEmbedder(error)).prefetch("hola")  # type: ignore[arg-type]
        with pytest.raises(type(error)):
            await task

    assert phases.embed_status == status
    assert phases.embed_ms is not None


async def test_prefetch_records_a_cancelled_embedding() -> None:
    with turn_phases() as phases:
        task = _TurnQueryEmbedder(_HangingEmbedder()).prefetch("hola")  # type: ignore[arg-type]
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    assert phases.embed_status == "cancelled"
