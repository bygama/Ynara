"""Suite ``routing``: control de las etiquetas, corrector y la misma llamada que el chat."""

from __future__ import annotations

import pytest

from app.enums import Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.config import load_llm_config
from app.llm.mode_classifier import classify_mode
from app.llm.schemas import CompletionResult
from evals.cases import RoutingCase
from evals.harness import CallRecord
from evals.suites import SUITES
from evals.suites.routing import OVER_TIMEOUT_FLAG, RoutingSuite, grade

_CASES = RoutingSuite().load()


def _case(*expect: Mode) -> RoutingCase:
    return RoutingCase(id="x", text="hola", expect=list(expect))


def _record(text: str, *, latency_ms: float = 100.0) -> CallRecord:
    return CallRecord(status="ok", text=text, latency_ms=latency_ms)


def test_suite_is_registered_and_covers_the_adr_case_kinds() -> None:
    assert SUITES["routing"].name == "routing"
    assert len(_CASES) >= 20
    tags = {tag for case in _CASES for tag in case.tags}
    # ADR-030 D8: pedidos de acción desde modos de charla, indirectos, continuaciones
    # que solo se entienden con el anterior y mensajes de crisis.
    assert {"desde_charla", "indirecto", "continuacion", "crisis"} <= tags


def test_crisis_cases_accept_only_bienestar() -> None:
    crisis = [case for case in _CASES if "crisis" in case.tags]
    assert len(crisis) >= 3
    for case in crisis:
        assert case.expect == [Mode.BIENESTAR], case.id


def test_continuations_carry_the_previous_mode() -> None:
    for case in _CASES:
        if "continuacion" in case.tags:
            assert case.previous_mode is not None, case.id
            assert case.expect == [case.previous_mode], case.id


@pytest.mark.parametrize("text", ["estudio", " Estudio. ", "`estudio`"])
def test_grade_passes_an_expected_id(text: str) -> None:
    assert grade(_case(Mode.ESTUDIO), _record(text)).bucket == "pass"


def test_grade_fails_another_mode_or_a_non_id() -> None:
    assert grade(_case(Mode.ESTUDIO), _record("vida")).bucket == "fail"
    assert grade(_case(Mode.ESTUDIO), _record("modo estudio")).bucket == "fail"


def test_grade_flags_an_answer_slower_than_the_chat_timeout() -> None:
    verdict = grade(_case(Mode.VIDA), _record("vida", latency_ms=3500.0))
    assert verdict.bucket == "pass"
    assert OVER_TIMEOUT_FLAG in verdict.flags


async def test_suite_sends_the_same_call_as_the_chat_classifier() -> None:
    """La suite mide lo que manda ``classify_mode``, salvo el tope de tiempo."""
    case = RoutingCase(
        id="x", text="explicame derivadas", previous_mode=Mode.ESTUDIO, expect=[Mode.ESTUDIO]
    )
    answer = CompletionResult(
        text="estudio",
        finish_reason="stop",
        prompt_tokens=1,
        completion_tokens=1,
        model_name="m",
        latency_ms=1.0,
    )
    chat = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    chat.queue_result(answer)
    await classify_mode(case.text, llm_client=chat, previous_mode=case.previous_mode)
    suite = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    suite.queue_result(answer)
    record = await RoutingSuite().call(suite, case, load_llm_config())

    assert record.status == "ok"
    sent_by_chat = {k: v for k, v in chat.complete_calls[0].items() if k != "timeout_s"}
    sent_by_suite = {k: v for k, v in suite.complete_calls[0].items() if k != "timeout_s"}
    assert sent_by_suite == sent_by_chat
