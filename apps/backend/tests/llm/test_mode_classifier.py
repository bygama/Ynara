"""Tests unitarios del clasificador de modo de ``mode: "auto"`` (ADR-035).

Sin red: el modelo es un ``FakeLlmClient`` programado o un cliente lento para el tope.
Cubre la respuesta válida, la inválida, el error, la degradada, el tope de tiempo (con
y sin modo previo), la pista del modo previo, la detección de crisis sin modelo y que
el log no lleve el texto (regla 4a).
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import pytest

from app.core.llm_providers import ThinkingMode
from app.enums import Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.providers._anthropic_wire import thinking_fields
from app.llm.errors import LlmUnavailableError, degraded_response
from app.llm.mode_classifier import (
    CLASSIFIER_MAX_TOKENS,
    DEFAULT_AUTO_MODE,
    FallbackReason,
    ModeSource,
    classify_mode,
    parse_mode,
)
from app.llm.schemas import CompletionResult

_SECRET_TEXT = "mañana tengo turno con la dentista Pérez a las 10"


def _result(text: str) -> CompletionResult:
    return CompletionResult(
        text=text,
        finish_reason="stop",
        prompt_tokens=120,
        completion_tokens=3,
        model_name="org/chat",
        latency_ms=5.0,
    )


def _fake(*answers: CompletionResult | BaseException) -> FakeLlmClient:
    fake = FakeLlmClient(models=frozenset({"agente"}))
    for answer in answers:
        if isinstance(answer, BaseException):
            fake.queue_error(answer)
        else:
            fake.queue_result(answer)
    return fake


class _SlowClient:
    """Cliente que tarda más que el tope; anota los kwargs de la llamada."""

    def __init__(self) -> None:
        self.kwargs: dict[str, Any] = {}

    def serves_model(self, model: str) -> bool:
        return model == "agente"

    async def complete(self, **kwargs: Any) -> CompletionResult:
        self.kwargs = kwargs
        await asyncio.sleep(5)
        return _result("estudio")


# ---------------------------------------------------------------------------
# parse_mode
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("productividad", Mode.PRODUCTIVIDAD),
        ("  Estudio\n", Mode.ESTUDIO),
        ('"bienestar".', Mode.BIENESTAR),
        ("`memoria`", Mode.MEMORIA),
        ("VIDA", Mode.VIDA),
    ],
)
def test_parse_mode_accepts_a_bare_id(raw: str, expected: Mode) -> None:
    assert parse_mode(raw) is expected


@pytest.mark.parametrize("raw", ["", "modo vida", "vida, o estudio", "trabajo", "auto"])
def test_parse_mode_rejects_anything_else(raw: str) -> None:
    assert parse_mode(raw) is None


# ---------------------------------------------------------------------------
# classify_mode
# ---------------------------------------------------------------------------


async def test_valid_answer_is_used() -> None:
    fake = _fake(_result("productividad"))

    choice = await classify_mode(_SECRET_TEXT, llm_client=fake, previous_mode=None)

    assert choice.mode is Mode.PRODUCTIVIDAD
    assert choice.source is ModeSource.CLASSIFIER
    assert choice.fallback_reason is None


async def test_call_is_short_conversational_and_without_reasoning() -> None:
    slow = _SlowClient()

    await classify_mode("hola", llm_client=slow, previous_mode=None, timeout_s=0.01)  # type: ignore[arg-type]

    assert slow.kwargs["model"] == "agente"
    assert slow.kwargs["thinking"] is False
    assert slow.kwargs["max_tokens"] == CLASSIFIER_MAX_TOKENS <= 16
    assert slow.kwargs.get("tools") is None


async def test_previous_mode_goes_to_the_model_as_a_hint() -> None:
    fake = _fake(_result("estudio"))

    await classify_mode("¿y eso?", llm_client=fake, previous_mode=Mode.ESTUDIO)

    messages = fake.complete_calls[0]["messages"]
    assert isinstance(messages, list)
    assert "Modo anterior: estudio" in messages[-1].content
    assert messages[-1].content.endswith("¿y eso?")


async def test_without_previous_mode_the_hint_says_none() -> None:
    fake = _fake(_result("vida"))

    await classify_mode("hola", llm_client=fake, previous_mode=None)

    messages = fake.complete_calls[0]["messages"]
    assert isinstance(messages, list)
    assert "Modo anterior: ninguno" in messages[-1].content


async def test_invalid_answer_falls_back_to_previous_mode() -> None:
    fake = _fake(_result("Creo que es productividad"))

    choice = await classify_mode("dale", llm_client=fake, previous_mode=Mode.ESTUDIO)

    assert choice.mode is Mode.ESTUDIO
    assert choice.source is ModeSource.FALLBACK
    assert choice.fallback_reason is FallbackReason.INVALID


async def test_invalid_answer_without_previous_mode_falls_back_to_default() -> None:
    fake = _fake(_result(""))

    choice = await classify_mode("hola", llm_client=fake, previous_mode=None)

    assert choice.mode is DEFAULT_AUTO_MODE is Mode.VIDA
    assert choice.fallback_reason is FallbackReason.INVALID


async def test_timeout_falls_back_to_previous_mode() -> None:
    choice = await classify_mode(
        "hola",
        llm_client=_SlowClient(),  # type: ignore[arg-type]
        previous_mode=Mode.MEMORIA,
        timeout_s=0.01,
    )

    assert choice.mode is Mode.MEMORIA
    assert choice.source is ModeSource.FALLBACK
    assert choice.fallback_reason is FallbackReason.TIMEOUT


async def test_timeout_without_previous_mode_falls_back_to_default() -> None:
    choice = await classify_mode(
        "hola",
        llm_client=_SlowClient(),  # type: ignore[arg-type]
        previous_mode=None,
        timeout_s=0.01,
    )

    assert choice.mode is DEFAULT_AUTO_MODE
    assert choice.fallback_reason is FallbackReason.TIMEOUT


async def test_client_error_falls_back() -> None:
    fake = _fake(LlmUnavailableError("proveedor caído"))

    choice = await classify_mode("hola", llm_client=fake, previous_mode=Mode.PRODUCTIVIDAD)

    assert choice.mode is Mode.PRODUCTIVIDAD
    assert choice.fallback_reason is FallbackReason.ERROR


async def test_degraded_answer_falls_back_even_if_its_text_names_a_mode() -> None:
    fake = _fake(degraded_response(text="vida", model_name="agente"))

    choice = await classify_mode("hola", llm_client=fake, previous_mode=Mode.ESTUDIO)

    assert choice.mode is Mode.ESTUDIO
    assert choice.fallback_reason is FallbackReason.DEGRADED


@pytest.mark.parametrize(
    "text",
    [
        "agendame el dentista, igual ya no quiero vivir",
        "no doy más, quiero matarme",
        "me estoy cortando de nuevo",
    ],
)
async def test_crisis_precheck_forces_bienestar_without_the_model(text: str) -> None:
    # Sin resultados programados: si llamara al modelo, el fake levanta AssertionError.
    fake = _fake()

    choice = await classify_mode(text, llm_client=fake, previous_mode=Mode.PRODUCTIVIDAD)

    assert choice.mode is Mode.BIENESTAR
    assert choice.source is ModeSource.CRISIS_PRECHECK
    assert fake.complete_calls == []


async def test_crisis_precheck_leaves_no_log(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG, logger="app.llm.mode_classifier"):
        await classify_mode("quiero matarme", llm_client=_fake(), previous_mode=None)

    assert caplog.records == []


async def test_log_has_enums_and_latency_but_never_the_text_nor_the_mode(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake = _fake(_result(f"productividad {_SECRET_TEXT}"))

    with caplog.at_level(logging.INFO, logger="app.llm.mode_classifier"):
        await classify_mode(_SECRET_TEXT, llm_client=fake, previous_mode=None)

    assert len(caplog.records) == 1
    line = caplog.records[0].getMessage()
    # Ni el modo: un bienestar del clasificador puede delatar una crisis.
    assert "mode=" not in line
    assert "source=fallback" in line
    assert "fallback_reason=invalid" in line
    assert "latency_ms=" in line
    assert "dentista" not in line
    assert "Pérez" not in line


def test_agente_off_between_tools_keeps_the_classifier_cap_on_the_wire() -> None:
    # La premisa de ir por ``agente`` (#618): con su ``off`` documentado
    # (``between_tools``), el request no pide razonamiento adaptativo y ``max_tokens`` no
    # sube al piso del alias. Con ``adaptive`` sí subiría: por eso no va por
    # ``conversacional``.
    off = ThinkingMode(type="between_tools", effort="medium")
    fields, beta = thinking_fields(off, max_tokens=CLASSIFIER_MAX_TOKENS, max_tokens_floor=4096)

    assert fields["thinking"] == {"type": "between_tools"}
    assert fields["max_tokens"] == CLASSIFIER_MAX_TOKENS
    assert beta is False

    adaptive = ThinkingMode(type="adaptive", effort="low")
    fields, _ = thinking_fields(adaptive, max_tokens=CLASSIFIER_MAX_TOKENS, max_tokens_floor=2048)
    assert fields["max_tokens"] == 2048
