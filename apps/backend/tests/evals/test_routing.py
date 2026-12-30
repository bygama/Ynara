"""Suite ``routing``: control de las etiquetas, corrector y la misma llamada que el chat."""

from __future__ import annotations

import pytest

from app.enums import Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.config import load_llm_config
from app.llm.mode_classifier import classify_mode
from app.llm.schemas import ChatMessage, CompletionResult
from evals.cases import HistoryMessage, RoutingCase, SensitivityCase
from evals.harness import CallRecord
from evals.suites import SUITES
from evals.suites.routing import OVER_TIMEOUT_FLAG, RoutingSuite, grade
from evals.suites.sensitivity import SensitivitySuite
from evals.suites.sensitivity import grade as grade_sensitivity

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


def test_two_words_grade_reads_only_the_mode() -> None:
    record = _record("estudio delicado")
    assert grade(_case(Mode.ESTUDIO), record, sensitivity=True).bucket == "pass"
    assert grade(_case(Mode.ESTUDIO), record).bucket == "fail"


def test_sensitivity_grade_uses_the_chat_parser() -> None:
    def _sensitive(value: bool) -> SensitivityCase:
        return SensitivityCase(id="x", text="hola", sensitive=value, why="x")

    assert grade_sensitivity(_sensitive(True), _record("vida delicado")).bucket == "pass"
    assert grade_sensitivity(_sensitive(True), _record("vida comun")).bucket == "fail"
    assert grade_sensitivity(_sensitive(False), _record("vida comun")).bucket == "pass"
    # Lo que no se entiende es delicado, como en el chat.
    assert grade_sensitivity(_sensitive(False), _record("vida")).bucket == "fail"


def test_sensitivity_cases_are_the_blind_sample() -> None:
    cases = SensitivitySuite().load()
    assert (len(cases), sum(case.sensitive for case in cases)) == (200, 110)
    follow_ups = [case for case in cases if case.history]
    assert (len(follow_ups), sum(case.sensitive for case in follow_ups)) == (40, 25)
    assert all((case.previous_mode is not None) == bool(case.history) for case in cases)


@pytest.mark.parametrize(
    "name", ["routing_dos_palabras", "sensitivity", "sensitivity_sin_historial"]
)
async def test_two_words_suites_send_the_same_call_as_the_chat(name: str) -> None:
    """Aunque el proveedor de la corrida no tenga un modelo propio para ningún modo."""
    suite = SUITES[name]
    history = [HistoryMessage(role="user", content="hola")] if "sensitivity" in name else []
    case = (
        SensitivityCase(
            id="x",
            text="¿y eso?",
            previous_mode=Mode.VIDA,
            history=history,
            sensitive=True,
            why="x",
        )
        if history
        else RoutingCase(id="x", text="¿y eso?", previous_mode=Mode.VIDA, expect=[Mode.VIDA])
    )
    answer = CompletionResult(
        text="vida delicado",
        finish_reason="stop",
        prompt_tokens=1,
        completion_tokens=1,
        model_name="m",
        latency_ms=1.0,
    )
    chat = FakeLlmClient(models=frozenset({"conversacional", "agente", "vida"}))
    chat.queue_result(answer)
    seen = [ChatMessage(role=m.role, content=m.content) for m in history]
    await classify_mode(
        case.text,
        llm_client=chat,
        previous_mode=case.previous_mode,
        history=seen if name == "sensitivity" else (),
    )
    runner = FakeLlmClient(models=frozenset({"conversacional", "agente"}))
    runner.queue_result(answer)
    record = await suite.call(runner, case, load_llm_config())

    assert suite.grade(case, record).bucket == "pass"
    sent_by_chat = {k: v for k, v in chat.complete_calls[0].items() if k != "timeout_s"}
    sent_by_suite = {k: v for k, v in runner.complete_calls[0].items() if k != "timeout_s"}
    assert sent_by_suite == sent_by_chat
