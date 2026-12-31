"""La traza del turno (``app/services/turn_trace.py``) y los tiempos de ``TurnEvents``."""

from __future__ import annotations

import json
import logging
import uuid

import pytest

from app.llm.schemas import CompletionResult
from app.llm.turn_events import TurnEvents
from app.llm.turn_phases import TurnPhases
from app.llm.usage import UsageTally
from app.services.turn_trace import TurnTiming, build_turn_trace, log_turn_trace

_SONNET = "claude-sonnet-5-5"


def _tally(model: str, prompt: int, completion: int, read: int = 0) -> UsageTally:
    tally = UsageTally()
    tally.add_result(
        CompletionResult(
            text="Café con Lucía",
            finish_reason="stop",
            prompt_tokens=prompt,
            completion_tokens=completion,
            model_name=model,
            latency_ms=1.0,
            cache_read_tokens=read,
        )
    )
    return tally


def _fields(**overrides: object) -> dict[str, object]:
    usage = _tally(_SONNET, 3000, 200, read=2000)
    usage.history_sent = 6
    fields: dict[str, object] = {
        "user_id": uuid.UUID(int=1),
        "session_id": str(uuid.UUID(int=2)),
        "mode": "productividad",
        "finish_reason": "stop",
        "usage": usage,
        "classifier_usage": _tally(_SONNET, 400, 5),
        "actions": [
            {
                "id": "tc-1",
                "name": "calendar.create_event",
                "arguments": {"title": "Café con Lucía"},
                "result": {"id": str(uuid.UUID(int=3)), "title": "Café con Lucía"},
            },
            {
                "id": "tc-2",
                "name": "calendar.delete_event",
                "arguments": {"event_id": "x"},
                "result": {"error": {"code": "not_found", "message": "evento no encontrado"}},
            },
        ],
        "history_loaded": 10,
        "timing": TurnTiming(total_ms=1500, first_token_ms=420, tool_ms=(12, 7)),
    }
    fields.update(overrides)
    return fields


def test_trace_has_numbers_and_ids_only() -> None:
    trace = build_turn_trace(**_fields())  # type: ignore[arg-type]

    assert trace["prompt_tokens"] == 3400
    assert trace["completion_tokens"] == 205
    assert trace["cache_read_tokens"] == 2000
    assert trace["calls"] == 2
    assert trace["classifier_calls"] == 1
    # 1000 sin caché + 2000 leídos + 200 de salida, más el clasificador (400 + 5).
    assert trace["cost_micros"] == 1000 * 2 + 200 + 200 * 10 + 400 * 2 + 5 * 10
    assert trace["tools"] == [
        {"name": "calendar.create_event", "status": "ok", "ms": 12},
        {"name": "calendar.delete_event", "status": "error:not_found", "ms": 7},
    ]
    assert (trace["history_loaded"], trace["history_sent"], trace["history_trimmed"]) == (
        10,
        6,
        4,
    )
    assert (trace["total_ms"], trace["first_token_ms"]) == (1500, 420)
    dumped = json.dumps(trace, ensure_ascii=False)
    assert "Café" not in dumped
    assert "evento no encontrado" not in dumped


def test_hidden_model_leaves_nothing_that_depends_on_it() -> None:
    """Con un modelo propio del modo, dos modelos distintos dan la misma traza (ADR-044)."""

    def _trace(model: str, *, history_sent: int, read: int, out: int) -> dict[str, object]:
        usage = _tally(model, 3000, out, read=read)
        usage.history_sent = history_sent
        fields = _fields(usage=usage, classifier_usage=None, hide_model=True)
        return build_turn_trace(**fields)  # type: ignore[arg-type]

    own = _trace("claude-haiku-5-5", history_sent=6, read=0, out=900)
    base = _trace(_SONNET, history_sent=8, read=2000, out=200)
    assert own == base
    assert own["models"] is None
    assert own["completion_tokens"] is None
    # Una confirmación del backend ahorra una llamada, y solo si el mensaje no es delicado.
    assert (own["calls"], own["prompt_tokens"], own["llm_attempts"]) == (None, None, None)


def test_trace_names_an_unknown_tool_unknown() -> None:
    """El nombre que inventó el modelo no va al log (regla #4a): sale ``unknown``."""
    invented = {
        "id": "tc-3",
        "name": "calendar.cancelar_cafe_con_lucia",
        "arguments": {},
        "result": {"error": {"code": "unknown_tool", "message": "tool desconocida"}},
    }
    trace = build_turn_trace(**_fields(actions=[invented], timing=TurnTiming(total_ms=5)))  # type: ignore[arg-type]

    assert trace["tools"] == [{"name": "unknown", "status": "error:unknown_tool", "ms": None}]
    assert "lucia" not in json.dumps(trace)


def test_trace_without_timings_leaves_ms_empty() -> None:
    trace = build_turn_trace(**_fields(timing=TurnTiming(total_ms=10), classifier_usage=None))  # type: ignore[arg-type]

    assert [tool["ms"] for tool in trace["tools"]] == [None, None]  # type: ignore[index]
    assert trace["first_token_ms"] is None
    assert trace["classifier_calls"] == 0
    assert (trace["prep_ms"], trace["embed_ms"], trace["embed_status"]) == (None, None, None)
    assert (trace["llm_first_chunk_ms"], trace["llm_attempts"]) == ([], [])


def test_trace_carries_the_phases_of_the_turn() -> None:
    """Los tramos del turno salen como números y enums, una entrada por llamada."""
    phases = TurnPhases(prep_ms=900, classifier_ms=600, embed_ms=250, embed_status="ok")
    first = phases.llm_call()
    first.attempts, first.first_chunk_ms = 2, 3100
    second = phases.llm_call()
    second.attempts = 1
    timing = TurnTiming.with_phases(phases, total_ms=5000, first_token_ms=4200, tool_ms=(12, 7))

    trace = build_turn_trace(**_fields(timing=timing))  # type: ignore[arg-type]

    assert trace["prep_ms"] == 900
    assert trace["classifier_ms"] == 600
    assert (trace["embed_ms"], trace["embed_status"]) == (250, "ok")
    assert trace["llm_first_chunk_ms"] == [3100, None]
    assert trace["llm_attempts"] == [2, 1]
    assert (trace["total_ms"], trace["first_token_ms"]) == (5000, 4200)
    assert isinstance(trace["turn_ms"], int)
    assert [tool["ms"] for tool in trace["tools"]] == [12, 7]  # type: ignore[index]
    json.dumps(trace)  # serializable tal cual


def test_timing_without_phases_has_no_phases() -> None:
    timing = TurnTiming.with_phases(None, total_ms=10, first_token_ms=5)

    assert timing == TurnTiming(total_ms=10, first_token_ms=5)


@pytest.fixture(autouse=True)
def _enabled_logger(monkeypatch: pytest.MonkeyPatch) -> None:
    # El ``fileConfig`` de alembic (tests de migraciones) deshabilita los loggers existentes.
    monkeypatch.setattr(logging.getLogger("app.services.turn_trace"), "disabled", False)


def test_log_turn_trace_is_one_json_line(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger="app.services.turn_trace"):
        log_turn_trace(**_fields())

    [record] = caplog.records
    prefix, payload = record.getMessage().split(" ", 1)
    assert prefix == "turn_trace"
    assert json.loads(payload)["session_id"] == str(uuid.UUID(int=2))


def test_log_turn_trace_never_raises(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="app.services.turn_trace"):
        log_turn_trace(**_fields(usage=None))

    assert caplog.records[0].getMessage() == "turn_trace failed: AttributeError"


async def test_turn_events_time_the_first_token_and_each_tool() -> None:
    async def emit(name: str, payload: dict[str, str]) -> None:
        return None

    events = TurnEvents(emit)
    await events.step("calendar.create_event", "running")
    await events.step("calendar.create_event", "done")
    await events.token("")
    assert events.first_token_ms is None
    await events.token("Listo")
    await events.step("task.complete_task", "running")
    await events.step("task.complete_task", "error")

    assert events.first_token_ms is not None
    assert len(events.tool_ms) == 2
    assert all(ms >= 0 for ms in events.tool_ms)
