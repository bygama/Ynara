"""Tests unitarios del clasificador de modo de ``mode: "auto"`` (ADR-035).

Sin red: el modelo es un ``FakeLlmClient`` programado o un cliente lento para el tope.
Cubre la respuesta válida, la inválida, el error, la degradada, el tope de tiempo (con
y sin modo previo), la pista del modo previo, la detección de crisis sin modelo y que
el log no lleve el texto (regla 4a).

Con un modelo propio en algún modo (ADR-044) cubre también la segunda palabra: qué pedido
sale, cómo se lee la respuesta y que toda duda cuente como delicado.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import pytest

from app.core.llm_providers import ThinkingMode
from app.enums import Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.clients.pool import ClientPool, FirstHealthy
from app.llm.clients.providers._anthropic_wire import thinking_fields
from app.llm.clients.resilient import ResilientClient
from app.llm.errors import LlmUnavailableError, degraded_response
from app.llm.mode_classifier import (
    CLASSIFIER_MAX_TOKENS,
    CLASSIFIER_SYSTEM_PROMPT,
    DEFAULT_AUTO_MODE,
    SENSITIVITY_PROMPT,
    FallbackReason,
    ModeSource,
    classify_mode,
    parse_answer,
    parse_mode,
)
from app.llm.schemas import ChatMessage, CompletionResult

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


def _fake(*answers: CompletionResult | BaseException, own: str | None = None) -> FakeLlmClient:
    fake = FakeLlmClient(models=frozenset({"agente", *([own] if own else [])}))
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


# ---------------------------------------------------------------------------
# La marca de delicado (ADR-044)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "mode", "sensitive"),
    [
        ("vida comun", Mode.VIDA, False),
        ("vida común", Mode.VIDA, False),
        (" «Estudio COMUN». ", Mode.ESTUDIO, False),
        ("vida delicado", Mode.VIDA, True),
        ("vida", Mode.VIDA, True),
        ("vida normal", Mode.VIDA, True),
        ("vida nocomun", Mode.VIDA, True),
        ("vida no comun", Mode.VIDA, True),
        ("vida comun delicado", Mode.VIDA, True),
        ("vida, comun", Mode.VIDA, True),
        ("comun", None, True),
        ("comun vida", None, True),
        ("modo vida", None, True),
        ("", None, True),
        ("  \n", None, True),
    ],
)
def test_parse_answer_is_common_only_with_the_two_exact_words(
    raw: str, mode: Mode | None, sensitive: bool
) -> None:
    assert parse_answer(raw) == (mode, sensitive)


_HISTORY = [
    ChatMessage(role="user", content="primero"),
    ChatMessage(role="user", content="a" * 100 + "b" * 500),
    ChatMessage(role="assistant", content="¿Y cómo sigue?"),
    ChatMessage(role="user", content="bien"),
    ChatMessage(role="assistant", content="Me alegro."),
]


async def test_with_an_own_mode_model_it_asks_for_two_words() -> None:
    fake = _fake(_result("vida comun"), own="vida")

    choice = await classify_mode(
        "¿y mañana?", llm_client=fake, previous_mode=Mode.VIDA, history=_HISTORY
    )

    assert (choice.mode, choice.source, choice.sensitive) == (
        Mode.VIDA,
        ModeSource.CLASSIFIER,
        False,
    )
    assert "sensitive" not in repr(choice)
    [call] = fake.complete_calls
    assert (call["max_tokens"], call["temperature"], call["thinking"]) == (24, 0.0, False)
    system, user = call["messages"]
    assert system.content == CLASSIFIER_SYSTEM_PROMPT + SENSITIVITY_PROMPT
    # Los últimos cuatro, cada uno con sus últimos 500 caracteres.
    assert user.content == (
        "Modo anterior: vida\n\n"
        "Se venía hablando:\n"
        f"Persona: {'b' * 500}\n"
        "Ynara: ¿Y cómo sigue?\n"
        "Persona: bien\n"
        "Ynara: Me alegro.\n"
        "\n"
        "Mensaje:\n¿y mañana?"
    )


async def test_without_history_the_message_is_the_one_of_always() -> None:
    fake = _fake(_result("vida comun"), own="vida")
    await classify_mode("hola", llm_client=fake, previous_mode=None)
    assert fake.complete_calls[0]["messages"][1].content == (
        "Modo anterior: ninguno\n\nMensaje:\nhola"
    )


@pytest.mark.parametrize("own", [None, "clasificador"])
async def test_without_an_own_mode_model_the_request_is_the_one_of_always(own: str | None) -> None:
    fake = _fake(_result("vida"), own=own)

    choice = await classify_mode("hola", llm_client=fake, previous_mode=Mode.VIDA, history=_HISTORY)

    assert (choice.mode, choice.sensitive) == (Mode.VIDA, True)
    [call] = fake.complete_calls
    assert call["max_tokens"] == CLASSIFIER_MAX_TOKENS
    assert [message.content for message in call["messages"]] == [
        CLASSIFIER_SYSTEM_PROMPT,
        "Modo anterior: vida\n\nMensaje:\nhola",
    ]


@pytest.mark.parametrize(
    ("text", "answer"),
    [
        ("hola", LlmUnavailableError("caído")),
        ("hola", degraded_response(text="", model_name="m")),
        ("hola", _result("no sé, comun")),
        ("hola", _result("estudio delicado")),
        ("quiero matarme", None),
    ],
    ids=["error", "degradada", "invalida", "delicado", "crisis"],
)
async def test_any_doubt_is_sensitive(
    text: str, answer: CompletionResult | BaseException | None
) -> None:
    fake = _fake(*([answer] if answer is not None else []), own="vida")
    choice = await classify_mode(text, llm_client=fake, previous_mode=Mode.VIDA)
    assert choice.sensitive is True


class _HungHaiku(_SlowClient):
    """Un proveedor con el modelo del clasificador colgado."""

    calls = 0

    def serves_model(self, _model: str) -> bool:
        return True

    def model_id(self, model: str) -> str:
        return "chico" if model == "clasificador" else "grande"

    async def complete(self, **kwargs: Any) -> CompletionResult:
        self.calls += 1
        return await super().complete(**kwargs)


async def test_a_hung_classifier_stops_making_people_wait() -> None:
    """A la quinta se abre su breaker: la siguiente cae al respaldo sin esperar."""
    hung = _HungHaiku()
    client = ResilientClient(ClientPool([hung], FirstHealthy()))  # type: ignore[list-item]

    for _ in range(5):
        choice = await classify_mode(
            "hola", llm_client=client, previous_mode=Mode.VIDA, timeout_s=0.3
        )
        assert choice.fallback_reason is FallbackReason.TIMEOUT
        assert choice.sensitive is True
    started = time.monotonic()
    choice = await classify_mode("hola", llm_client=client, previous_mode=Mode.VIDA, timeout_s=3)

    assert hung.calls == 5
    assert time.monotonic() - started < 0.3
    assert choice.fallback_reason is FallbackReason.DEGRADED
