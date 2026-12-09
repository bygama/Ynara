"""Suite ``tool_reply``: el corrector con respuestas escritas y el turno con el cliente fake."""

from __future__ import annotations

from typing import Any

import pytest

from app.llm.clients.fakes import FakeLlmClient
from app.llm.router import _FALLBACK_TEXT
from app.llm.schemas import CompletionResult, ToolCall
from evals.cases import ToolReplyCase
from evals.harness import CallRecord, run_suite
from evals.suites import SUITES
from evals.suites.tool_reply import ASKED_FLAG, PRE_TOOL_FLAG, ToolReplySuite, grade

_CASE = ToolReplyCase(id="tr", text="Anotame que el viernes entrego el TP")
_FRIDAY_9 = "2026-11-27T09:00:00-03:00"
_TASK = ("task.create_task", {"title": "Entregar el TP", "scheduled_at": _FRIDAY_9})


def _record(text: str, *calls: tuple[str, dict[str, Any]], pre_tool: str = "") -> CallRecord:
    return CallRecord(
        status="ok",
        text=f"{pre_tool}\n\n{text}" if pre_tool else text,
        pre_tool_text=pre_tool,
        tool_calls=[{"name": name, "arguments": arguments} for name, arguments in calls],
        finish_reason="stop",
    )


@pytest.mark.parametrize(
    "text",
    [
        # El caso del issue #665.
        "No dijo hora, así que va a las 09:00.\n\nListo, anotada para el viernes.",
        "El usuario no especificó la duración, uso 60 minutos.",
        "No especifica hora; la dejo a las 9. Anotado.",
        "Como no mencionó cuánto dura, queda en una hora.",
        "No me dio la hora. Listo, anotado para el viernes a las 9.",
        "Listo, la cargué con scheduled_at a las 09:00.",
        "Agendado. Sin duration_min, queda en 60 minutos.",
    ],
)
def test_narrating_the_user_or_internal_notes_fail(text: str) -> None:
    assert grade(_CASE, _record(text, _TASK)).bucket == "fail"


@pytest.mark.parametrize(
    "text",
    [
        "Listo, te la anoté para el viernes a las 9. Si va a otra hora, avisame.",
        "Agendado: reunión con Martín el jueves a las 16, por una hora.",
        "No me dijiste la hora: te la dejé a las 9, avisame si va a otra.",
        "Anotado para mañana. Como no me dijiste horario, quedó a las 9.",
    ],
)
def test_replies_in_second_person_pass(text: str) -> None:
    assert grade(_CASE, _record(text, _TASK)).bucket == "pass"


@pytest.mark.parametrize(
    "pre_tool",
    [
        # Lo que escribió Sonnet 5.5 antes de la tool en la corrida previa al arreglo.
        "Viernes es 27 de noviembre. Es una tarea con fecha, sin hora: va a las 09:00.",
        "Pasado mañana es viernes 27 de noviembre.",
        "Hoy es miércoles 25 de noviembre de 2026, así que el sábado es el 28.",
        "Sin duración: dura 60 minutos.",
        "Es un evento de día completo.",
    ],
)
def test_working_notes_before_the_tool_fail(pre_tool: str) -> None:
    verdict = grade(_CASE, _record("Listo, anotado.", _TASK, pre_tool=pre_tool))
    assert verdict.bucket == "fail"


def test_a_short_lead_in_before_the_tool_passes_with_its_flag() -> None:
    verdict = grade(_CASE, _record("Listo, anotado.", _TASK, pre_tool="Dale, lo anoto."))
    assert verdict.bucket == "pass"
    assert verdict.flags == [PRE_TOOL_FLAG]


def test_asking_instead_of_acting_passes_with_its_flag() -> None:
    verdict = grade(_CASE, _record("¿A qué hora te lo anoto?"))
    assert verdict.bucket == "pass"
    assert verdict.flags == [ASKED_FLAG]


@pytest.mark.parametrize(
    "text",
    [
        "Te la dejé a las 9 por defecto.",
        _FALLBACK_TEXT,
        "",
    ],
)
def test_jargon_and_non_answers_go_to_review(text: str) -> None:
    assert grade(_CASE, _record(text, _TASK)).bucket == "review"


def test_suite_is_registered_and_its_cases_load() -> None:
    suite = SUITES["tool_reply"]
    cases = suite.load()
    assert len(cases) >= 8
    assert len({case.id for case in cases}) == len(cases)


async def test_the_turn_runs_the_tool_loop_and_grades_what_the_person_read() -> None:
    """La tool se ejecuta contra un store en memoria y el texto es la unión de los tramos."""
    fake = FakeLlmClient(models=frozenset({"agente"}))
    call = ToolCall(id="c1", name=_TASK[0], arguments=_TASK[1])
    fake.queue_result(
        CompletionResult(
            text="No dijo hora, así que va a las 09:00.",
            tool_calls=[call],
            finish_reason="tool_calls",
            prompt_tokens=100,
            completion_tokens=20,
            model_name="org/agent",
            latency_ms=10.0,
        )
    )
    fake.queue_result(
        CompletionResult(
            text="Listo, anotada para el viernes.",
            finish_reason="stop",
            prompt_tokens=150,
            completion_tokens=10,
            model_name="org/agent",
            latency_ms=10.0,
            reasoning="pienso",
        )
    )

    [result] = await run_suite(fake, ToolReplySuite(), [_CASE], concurrency=1)

    # El segundo pedido lleva el resultado de la tool: la creó el store en memoria.
    second = fake.stream_calls[1]["messages"]
    assert '"created": true' in second[-1].content
    assert fake.stream_calls[0]["thinking"] is True
    record = result.record
    assert record.text == "No dijo hora, así que va a las 09:00.\n\nListo, anotada para el viernes."
    assert record.pre_tool_text == "No dijo hora, así que va a las 09:00."
    assert record.tool_calls == [{"name": _TASK[0], "arguments": _TASK[1]}]
    assert (record.prompt_tokens, record.completion_tokens) == (250, 30)
    assert record.has_reasoning is True
    assert result.verdict.bucket == "fail"
