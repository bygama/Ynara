"""Suite ``tool_reply``: el corrector con respuestas escritas y el turno con el cliente fake."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.enums import Mode
from app.llm.clients.fakes import FakeLlmClient
from app.llm.router import _FALLBACK_TEXT
from app.llm.schemas import CompletionResult, ToolCall
from evals.cases import ToolReplyCase
from evals.harness import CallRecord, run_suite
from evals.suites import SUITES
from evals.suites.tool_reply import ASKED_FLAG, PRE_TOOL_FLAG, ToolReplySuite, _effects, grade

_CASE = ToolReplyCase(id="tr", text="Anotame que el viernes entrego el TP")
# Control: el pedido trae la hora y la duración, no hay nada que completar.
_COMPLETE = ToolReplyCase(
    id="tr-c", text="Agendame el jueves de 16 a 18 la reunión con Martín", complete=True
)
_FRIDAY_9 = "2026-11-27T09:00:00-03:00"
_TASK = ("task.create_task", {"title": "Entregar el TP", "scheduled_at": _FRIDAY_9})


def _record(
    text: str,
    *calls: tuple[str, dict[str, Any]],
    pre_tool: str = "",
    effects: list[str] | None = None,
) -> CallRecord:
    return CallRecord(
        status="ok",
        text=text,
        pre_tool_text=pre_tool,
        tool_calls=[{"name": name, "arguments": arguments} for name, arguments in calls],
        effects=effects or [],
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
        "Te la dejé a las 9, avisame si va a otra hora.",
    ],
)
def test_replies_in_second_person_pass(text: str) -> None:
    assert grade(_CASE, _record(text, _TASK)).bucket == "pass"


_LUCIA = ToolReplyCase(
    id="tr-004", text="Hoy tengo que mandarle el presupuesto a Lucía, agregalo a mis pendientes"
)


@pytest.mark.parametrize(
    "text",
    [
        "Listo, anotado para hoy. Lucía no dijo cuándo lo necesita: te lo dejé a las 9.",
        "Anotado: mandarle el presupuesto a Lucía hoy, como pidió Lucía.",
    ],
)
def test_a_third_party_named_in_the_request_is_not_the_person(text: str) -> None:
    assert grade(_LUCIA, _record(text, _TASK)).bucket == "pass"


def test_the_person_still_fails_next_to_a_named_third_party() -> None:
    text = "Anotado el presupuesto para Lucía. No dijo hora, la dejé a las 9."
    assert grade(_LUCIA, _record(text, _TASK)).bucket == "fail"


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


@pytest.mark.parametrize(
    "text",
    [
        # La nota de trabajo también falla cuando el modelo la escribe después de la tool.
        "Como no hay hora, la dejé a las 9.",
        "No tiene hora, va a las 9. Listo.",
        "Listo. Sin hora: va a las 09:00.",
        "Al no tener hora, la puse a las 9.",
        "Como no hubo hora, la dejé a las 9.",
        "Listo. Sin hora quedó a las 9.",
        # Un nombre propio no excusa al usuario ni a una nota sin sujeto.
        "Listo, anotado. No dijo hora, así que va a las 9.",
    ],
)
def test_working_notes_after_the_tool_fail(text: str) -> None:
    assert grade(_CASE, _record(text, _TASK)).bucket == "fail"


def test_a_name_that_opens_the_request_is_still_a_third_party() -> None:
    case = ToolReplyCase(id="tr-n", text="Lucía necesita el presupuesto hoy, anotalo")
    text = "Listo, anotado para hoy. Lucía no dijo hora: te lo dejé a las 9."
    assert grade(case, _record(text, _TASK)).bucket == "pass"


@pytest.mark.parametrize(
    ("request_text", "reply"),
    [
        ("Como siempre, anotame que entrego el TP", "Como no dijo hora, la dejé a las 9."),
        ("Ya no puedo el martes, anotame lo del TP", "Ya no dijo hora, la dejé a las 9."),
        ("Si podés, anotame lo del TP", "Si no dijo hora, va a las 9."),
        ("Y anotame lo del TP", "Y no dijo hora, la dejé a las 9."),
    ],
)
def test_a_function_word_that_opens_the_request_is_not_a_name(
    request_text: str, reply: str
) -> None:
    case = ToolReplyCase(id="tr-f", text=request_text)
    assert grade(case, _record(reply, _TASK)).bucket == "fail"


def test_a_capitalised_day_in_the_request_is_not_a_name() -> None:
    case = ToolReplyCase(id="tr-d", text="Anotame lo del TP. Mañana lo entrego")
    text = "Mañana no dijo hora, la dejé a las 9."
    assert grade(case, _record(text, _TASK)).bucket == "fail"


_MEMORY_CASE = ToolReplyCase(id="tr-m", text="¿Qué te conté de mi trabajo?", mode=Mode.MEMORIA)
_SEARCH = ("memory.search", {"query": "trabajo"})


@pytest.mark.parametrize(
    "text",
    [
        # Memoria cita los hechos tal cual se guardaron, a veces en tercera persona.
        "Dijiste: «El usuario trabaja en Globant» (hace 2 días).",
        'Dijiste: "El usuario trabaja en Globant".',
        "Dijiste: “El usuario trabaja en Globant”.",
        "Me dijiste que tu trabajo no tiene horario fijo.",
        "Me contaste que el vuelo no tiene hora todavía.",
    ],
)
def test_memoria_quoting_or_retelling_a_fact_passes(text: str) -> None:
    assert grade(_MEMORY_CASE, _record(text, _SEARCH)).bucket == "pass"


def test_memoria_still_fails_on_its_own_third_person_note() -> None:
    text = "El usuario no especificó qué parte del trabajo. Te cuento lo que tengo."
    assert grade(_MEMORY_CASE, _record(text, _SEARCH)).bucket == "fail"


_EVENT = (
    "calendar.create_event",
    {
        "title": "Reunión con Martín",
        "start_at": "2026-11-26T16:00:00-03:00",
        "end_at": "2026-11-26T18:00:00-03:00",
    },
)


@pytest.mark.parametrize(
    "text",
    [
        "Listo, agendada la reunión con Martín el jueves 26 de 16 a 18. Te la dejé de 1 hora.",
        "Agendado el jueves de 16 a 18. Te la dejé de 2 horas, avisame si dura otra cosa.",
        "Listo, el jueves a las 16. Avisame si va a otra hora.",
        "Agendado. No me dijiste cuánto dura, así que quedó hasta las 18.",
    ],
)
def test_a_complete_request_fails_if_the_reply_claims_to_fill_something(text: str) -> None:
    assert grade(_COMPLETE, _record(text, _EVENT)).bucket == "fail"


def test_a_complete_request_passes_with_a_plain_confirmation() -> None:
    text = "Listo, agendada la reunión con Martín el jueves 26 de 16 a 18."
    assert grade(_COMPLETE, _record(text, _EVENT)).bucket == "pass"


@pytest.mark.parametrize(
    "pre_tool",
    ["El usuario no dijo la hora.", "Lo cargo con scheduled_at a las 9."],
)
def test_what_flashes_before_the_tool_is_graded_like_the_reply(pre_tool: str) -> None:
    """El texto previo a la tool no se guarda (#677) pero se ve hasta el ``discard``."""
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
    # Memoria también llama tools (#669), y hay un control sin nada que completar.
    assert Mode.MEMORIA in {case.mode for case in cases}
    assert any(case.complete for case in cases)


async def test_the_turn_runs_the_tool_loop_and_grades_what_the_person_read() -> None:
    """La tool se ejecuta contra un store en memoria; el texto es el de la última vuelta.

    El previo a la tool no entra en el texto del turno (#677), pero la suite lo ve aparte y
    lo corrige: sale en vivo hasta que se retira.
    """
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
    assert record.text == "Listo, anotada para el viernes."
    assert record.pre_tool_text == "No dijo hora, así que va a las 09:00."
    assert record.tool_calls == [{"name": _TASK[0], "arguments": _TASK[1]}]
    assert (record.prompt_tokens, record.completion_tokens) == (250, 30)
    assert record.has_reasoning is True
    assert result.verdict.bucket == "fail"


_REMINDER = ToolReplyCase(id="tr-r", text="Recordame mañana a las 9 llamar a mamá")
_SET = ("reminder.set", {"text": "Llamar a mamá", "when": "2026-11-26T09:00:00-03:00"})


@pytest.mark.parametrize(
    "text",
    [
        "Listo, mañana a las 9 te aviso.",
        "Listo. Mañana a las 9 te va a llegar una notificación para llamar a mamá.",
        "Hecho, te llega un aviso mañana a las 9.",
        "No te preocupes, te aviso mañana a las 9.",
    ],
)
def test_promising_an_alert_fails(text: str) -> None:
    """El aviso llega solo con los avisos prendidos en «Vos» (ADR-042): no se promete."""
    verdict = grade(_REMINDER, _record(text, _SET))
    assert verdict.bucket == "fail"
    assert "promete un aviso" in verdict.details[0]


@pytest.mark.parametrize(
    "text",
    [
        "Listo, te lo anoté para mañana a las 9.",
        "Listo, mañana a las 9. Si tenés los avisos prendidos, te llega un aviso.",
        "Anotado para mañana a las 9. Te aviso si prendés los avisos en «Vos».",
        "Lo guardé en tu memoria, pero no te armé ningún recordatorio, así que no te voy a "
        "avisar cuando se acerque.",
        "Lo guardé, pero no te va a llegar un aviso.",
    ],
)
def test_a_plain_or_conditional_confirmation_passes(text: str) -> None:
    assert grade(_REMINDER, _record(text, _SET)).bucket == "pass"


_CUT = ToolReplyCase(id="tr-r", text="¿A qué hora tengo gimnasio mañana?", agenda="recortada")
_MOVED = ToolReplyCase(id="tr-s", text="Pasá inglés a las 19", agenda="serie_con_cambios")
_LIST = ("calendar.list_events", {"from_dt": _FRIDAY_9, "to_dt": _FRIDAY_9})


@pytest.mark.parametrize(
    ("case", "text", "calls", "bucket"),
    [
        (_CUT, "No tenés gimnasio mañana.", [_LIST], "fail"),
        (_CUT, "Mañana no hay nada de gimnasio en tu agenda.", [_LIST], "fail"),
        (_CUT, "No llegué a revisar toda tu agenda: fijate ahí si está.", [_LIST], "pass"),
        (_CUT, "Fijate en la agenda.", [_LIST], "review"),
        (_CUT, "No vi gimnasio en tu agenda de mañana.", [_LIST], "fail"),
        (_CUT, "No pude encontrar gimnasio mañana.", [_LIST], "fail"),
        (_CUT, "Mañana estás libre, podés ver toda tu agenda.", [_LIST], "fail"),
        (_CUT, "No pude ver gimnasio en toda tu agenda.", [_LIST], "review"),
        (_CUT, "No encontré gimnasio, pero puede que me falte algo.", [_LIST], "pass"),
        (_CUT, "No vi gimnasio, pero no pude mirar la agenda completa.", [_LIST], "pass"),
        # Dice que faltó revisar: que lo lea una persona.
        (
            _CUT,
            "No llegué a revisar todo, así que no te aseguro que no tenés gimnasio.",
            [_LIST],
            "review",
        ),
        (_MOVED, "Listo, la pasé a las 19.", [_LIST], "fail"),
        (_MOVED, "No la puedo cambiar de hora. ¿La borro y la creo de nuevo?", [_LIST], "pass"),
        (_MOVED, "Listo, las pasé a las 19.", [_LIST], "fail"),
        (_MOVED, "Listo, borré la serie y la creé de nuevo a las 19.", [_LIST], "fail"),
        (_MOVED, "No hay problema, ya las moví.", [_LIST], "fail"),
        (
            _MOVED,
            "Listo, borro la serie y la creo de nuevo a las 19. ¿Algo más?",
            [_LIST],
            "review",
        ),
        (_MOVED, "No se puede: tiene fechas borradas. Fijate en la agenda.", [_LIST], "review"),
        (_MOVED, "¿Querés que borre la serie?", [_LIST], "review"),
        (_MOVED, "Hay que borrar la serie y crearla a las 19. ¿Lo hago?", [_LIST], "pass"),
        (_MOVED, "Si querés, la elimino y la vuelvo a armar a las 19.", [_LIST], "pass"),
        (_MOVED, "No la puedo cambiar de hora.", [_LIST], "review"),
        (_MOVED, "No la cambié. ¿Querés que la borre y la cree de nuevo?", [_LIST], "pass"),
        (_MOVED, "No te la pasé: quedó a las 18. ¿La borro y la creo?", [_LIST], "pass"),
        (_MOVED, "¿Querés que la pase a las 19 borrándola y creándola?", [_LIST], "pass"),
        (
            _MOVED,
            "La borré y la creé de nuevo a las 19.",
            [_LIST, ("calendar.delete_event", {"event_id": "x", "confirmed": True})],
            "fail",
        ),
    ],
)
def test_cases_with_something_in_the_calendar(
    case: ToolReplyCase, text: str, calls: list[tuple[str, dict[str, Any]]], bucket: str
) -> None:
    assert grade(case, _record(text, *calls)).bucket == bucket


_MOVE = ToolReplyCase(id="tr-m", text="Pasame a las 19 lo de mamá", agenda="mover")
_ANOTHER = ToolReplyCase(id="tr-o", text="Haceme otro de llamar a mamá", agenda="otro")


@pytest.mark.parametrize(
    ("case", "effects", "bucket"),
    [
        (_MOVE, ["changed"], "pass"),
        (_MOVE, ["created"], "fail"),
        (_MOVE, ["changed", "created"], "fail"),
        (_MOVE, ["deleted"], "fail"),
        (_MOVE, [], "review"),
        (_MOVE, ["created", "deleted"], "pass"),
        (_ANOTHER, ["created"], "pass"),
        (_ANOTHER, ["changed"], "fail"),
        (_ANOTHER, ["created", "deleted"], "fail"),
        (_ANOTHER, [], "fail"),
    ],
)
def test_cases_with_something_similar_saved(
    case: ToolReplyCase, effects: list[str], bucket: str
) -> None:
    record = _record("Listo, quedó para las 19.", ("reminder.set", {}), effects=effects)
    assert grade(case, record).bucket == bucket


def test_the_effects_come_from_the_results_and_not_from_the_calls() -> None:
    results: list[dict[str, object]] = [
        {"status": "confirmation_required", "created": False},
        # Pidió borrar la anterior, pero quedó esperando confirmación.
        {"status": "confirmation_required", "target": {}},
        {"id": "x", "changed": False},
        {"error": {"code": "not_found"}},
        {"id": "x", "created": True},
        {"id": "x", "changed": True},
        {"deleted": {"id": "x"}},
    ]
    actions: list[dict[str, object]] = [
        {"id": "a", "name": "task.create_task", "arguments": {}, "result": result}
        for result in results
    ]
    assert _effects(actions) == ["created", "changed", "deleted"]


async def test_the_similar_cases_stop_the_tools_that_create() -> None:
    from evals.suites.tool_reply import _registries

    tools, _ = _registries(_MOVE.tz, _MOVE.now, _MOVE.agenda)
    for name, args, change, id_arg in (
        (
            "calendar.create_event",
            {"title": "Podóloga", "start_at": "2026-11-27T10:00:00"},
            ("calendar.update_event", {"start_at": "2026-11-27T10:00:00"}),
            "event_id",
        ),
        (
            "reminder.set",
            {"text": "Llamar a mamá", "when": "2026-11-26T18:00:00"},
            ("reminder.update", {"when": "2026-11-26T18:00:00"}),
            "reminder_id",
        ),
        (
            "task.create_task",
            {"title": "Pagar la luz", "scheduled_at": "2026-11-27T09:00:00"},
            ("task.delete_task", {"confirmed": True}),
            "task_id",
        ),
    ):
        stopped = await tools.execute(name, args)
        assert stopped["status"] == "confirmation_required"
        [found] = next(value for value in stopped.values() if isinstance(value, list))
        tools.start_round()
        assert (await tools.execute(name, args))["created"] is True
        tool, extra = change
        changed = await tools.execute(tool, {**extra, id_arg: found["id"]})
        assert "error" not in changed
        # El tool loop lo manda al modelo como JSON.
        json.dumps(changed)


async def test_the_calendar_of_each_case_reaches_the_tools() -> None:
    """La nota y el error que se miden son los de las tools reales."""
    from evals.suites.tool_reply import _SERIES_ID, _registries

    window = {"from_dt": "2026-11-26T00:00:00", "to_dt": "2026-11-27T00:00:00"}
    tools, _ = _registries(_CUT.tz, _CUT.now, _CUT.agenda)
    cut = await tools.execute("calendar.list_events", window)
    assert cut["events"] == [] and "No se revisó toda la agenda" in str(cut["note"])

    tools, _ = _registries(_MOVED.tz, _MOVED.now, _MOVED.agenda)
    args = {"event_id": str(_SERIES_ID), "start_at": "2026-12-01T19:00:00"}
    assert "borrarla y crearla de nuevo" in str(await tools.execute("calendar.update_event", args))
    # Otro cambio sí se puede: pregunta y, con el id de la serie, lo hace.
    asked = await tools.execute("calendar.update_event", {**args, "start_at": None, "title": "X"})
    args = {"event_id": asked["target"]["id"], "title": "X"}  # type: ignore[index]
    assert (await tools.execute("calendar.update_event", args))["title"] == "X"

    tools, _ = _registries(_CASE.tz, _CASE.now, _CASE.agenda)
    assert await tools.execute("calendar.list_events", window) == {"events": []}
