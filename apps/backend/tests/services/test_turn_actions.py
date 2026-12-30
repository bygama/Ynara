"""Tests del registro de acciones de un turno (``app/services/turn_actions.py``)."""

from __future__ import annotations

import uuid

from app.llm.actions_line import is_actions_line
from app.llm.prompts.instructions import REPLACED_ACTIONS_PREFIX
from app.llm.tools.duplicates import TurnStops, duplicate_result, which_one
from app.schemas.conversation_turn import TurnAction
from app.services.turn_actions import (
    ACTIONS_LINE_PREFIX,
    CARRIED_ACTIONS_MAX,
    UNKNOWN_TOOL,
    compact_actions,
    keeps_turn,
    known_tool_name,
    lasting_actions,
    render_actions_line,
    render_replaced_actions_line,
    with_actions_line,
)

EVENT_ID = str(uuid.UUID(int=1))
TASK_ID = str(uuid.UUID(int=2))


def _action(name: str, result: dict[str, object], arguments: dict[str, object] | None = None):
    return {"id": "tc-1", "name": name, "arguments": arguments or {}, "result": result}


def test_compact_keeps_effects_and_drops_reads_and_content() -> None:
    event = {"id": EVENT_ID, "title": "Café con Lucía", "start_at": "2026-12-10T10:00:00-03:00"}
    actions = [
        _action("calendar.list_events", {"events": [event]}),
        _action("calendar.create_event", event),
        _action("calendar.update_event", {**event, "changed": True}),
        _action("task.complete_task", {"id": TASK_ID, "title": "x", "changed": False}),
        _action("calendar.delete_event", {"deleted": event}),
        _action("memory.add", {"status": "ok", "action": "memory.add", "detail": "Anotado."}),
    ]

    compacted = compact_actions(actions)

    assert compacted == [
        TurnAction(name="calendar.create_event", status="ok", id=EVENT_ID, effect="created"),
        TurnAction(name="calendar.update_event", status="ok", id=EVENT_ID, effect="changed"),
        TurnAction(name="task.complete_task", status="ok", id=TASK_ID, effect="unchanged"),
        TurnAction(name="calendar.delete_event", status="ok", id=EVENT_ID, effect="deleted"),
        TurnAction(name="memory.add", status="ok"),
    ]
    dumped = repr([a.model_dump() for a in compacted or []])
    assert "Café" not in dumped
    assert "2026-12-10" not in dumped


def test_compact_a_duplicate_create_is_unchanged_not_created() -> None:
    """Un alta que devolvió la fila que ya existía (``created: False``) no creó nada (#664)."""
    event = {"id": EVENT_ID, "title": "Café", "created": False}
    task = {"id": TASK_ID, "title": "Pagar la luz", "status": "pending", "created": False}
    fresh = {"id": TASK_ID, "title": "Pagar la luz", "status": "pending", "created": True}

    assert compact_actions(
        [
            _action("calendar.create_event", event),
            _action("task.create_task", task),
            _action("reminder.set", {**task, "created": False}),
            _action("task.create_task", fresh),
        ]
    ) == [
        TurnAction(name="calendar.create_event", status="ok", id=EVENT_ID, effect="unchanged"),
        TurnAction(name="task.create_task", status="ok", id=TASK_ID, effect="unchanged"),
        TurnAction(name="reminder.set", status="ok", id=TASK_ID, effect="unchanged"),
        TurnAction(name="task.create_task", status="ok", id=TASK_ID, effect="created"),
    ]


def test_a_duplicate_create_leaves_no_lasting_effect() -> None:
    """El alta duplicada no se arrastra al regenerar ni salva un turno sin texto (#664)."""
    duplicate = compact_actions(
        [_action("task.create_task", {"id": TASK_ID, "title": "x", "created": False})]
    )

    assert duplicate is not None
    assert lasting_actions(duplicate) == []
    assert not keeps_turn(duplicate)


def test_compact_errors_and_confirmations() -> None:
    actions = [
        _action(
            "calendar.delete_event",
            {"error": {"code": "not_found", "message": "evento no encontrado"}},
            {"event_id": EVENT_ID, "confirmed": True},
        ),
        _action(
            "calendar.delete_event",
            {"status": "confirmation_required", "target": {"id": EVENT_ID, "title": "x"}},
        ),
        _action("reminder.set", {"status": "not_wired", "detail": "d"}),
        # Un id que no es UUID (texto libre del modelo) no se guarda.
        _action(
            "task.complete_task",
            {"error": {"code": "invalid_arguments", "message": "m"}},
            {"task_id": "la del dentista"},
        ),
    ]

    assert compact_actions(actions) == [
        TurnAction(name="calendar.delete_event", status="error", code="not_found", id=EVENT_ID),
        TurnAction(name="calendar.delete_event", status="confirmation_required", id=EVENT_ID),
        TurnAction(name="reminder.set", status="not_wired"),
        TurnAction(name="task.complete_task", status="error", code="invalid_arguments"),
    ]


def test_a_stopped_create_is_not_a_done_action() -> None:
    """Un alta frenada porque ya hay algo parecido no hizo nada, ni toca lo que encontró."""
    row = {"id": EVENT_ID, "title": "x"}
    created = duplicate_result(
        TurnStops(), "calendar.create_event", "x", key="events", similar=[row], options="o"
    )
    changed = which_one(TurnStops(), "calendar.update_event", row, [{"id": "otro"}], key="events")
    for stopped, name in ((created, "calendar.create_event"), (changed, "calendar.update_event")):
        assert stopped is not None

        compacted = compact_actions([_action(name, stopped)])

        assert compacted == [TurnAction(name=name, status="confirmation_required")]
        assert lasting_actions(compacted) == []
        assert not keeps_turn(compacted)


def test_unknown_tool_names_are_not_stored() -> None:
    """Un nombre que ningún registry conoce es texto del modelo: se guarda ``unknown``."""
    unknown = {"error": {"code": "unknown_tool", "message": "tool desconocida: x"}}
    actions = [
        _action("calendar.cancelar_cafe_con_lucia", unknown),
        _action("Café con Lucía", {"error": {"code": "invalid_arguments", "message": "m"}}),
    ]

    assert compact_actions(actions) == [
        TurnAction(name=UNKNOWN_TOOL, status="error", code="unknown_tool"),
        TurnAction(name=UNKNOWN_TOOL, status="error", code="invalid_arguments"),
    ]


def test_known_tool_name_keeps_registry_names() -> None:
    assert known_tool_name("calendar.create_event", {"id": EVENT_ID}) == "calendar.create_event"
    assert known_tool_name("memory.add", {"status": "ok"}) == "memory.add"
    assert known_tool_name(None, {}) == UNKNOWN_TOOL
    assert known_tool_name("a." + "b" * 80, {}) == UNKNOWN_TOOL


def test_compact_returns_none_without_effects() -> None:
    assert compact_actions([]) is None
    assert compact_actions([_action("task.list_tasks", {"tasks": []})]) is None


def test_render_line_format_is_compact_and_deterministic() -> None:
    actions = [
        TurnAction(name="calendar.create_event", status="ok", id=EVENT_ID, effect="created"),
        TurnAction(name="calendar.delete_event", status="error", code="not_found"),
    ]

    line = render_actions_line(actions)

    assert line == (
        f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id={EVENT_ID}; "
        "calendar.delete_event, error not_found]"
    )
    assert render_actions_line(list(actions)) == line


def test_with_actions_line_only_appends_when_there_are_actions() -> None:
    action = TurnAction(name="calendar.create_event", status="ok", id=EVENT_ID, effect="created")

    assert with_actions_line("Listo.", None) == "Listo."
    assert with_actions_line("Listo.", []) == "Listo."
    assert with_actions_line("Listo.", [action]) == f"Listo.\n\n{render_actions_line([action])}"


def _ok(name: str, row_id: str | None, effect: str) -> TurnAction:
    return TurnAction(name=name, status="ok", id=row_id, effect=effect)  # type: ignore[arg-type]


def test_lasting_actions_keeps_only_what_still_has_an_effect() -> None:
    """Lo que la versión anterior de un turno dejó hecho (#632): altas, cambios y bajas."""
    created = _ok("calendar.create_event", EVENT_ID, "created")
    changed = _ok("task.update_task", TASK_ID, "changed")
    actions = [
        created,
        TurnAction(name="task.complete_task", status="ok", id=TASK_ID, effect="unchanged"),
        changed,
        TurnAction(name="calendar.delete_event", status="error", code="not_found"),
        TurnAction(name="calendar.delete_event", status="confirmation_required", id=EVENT_ID),
        TurnAction(name="reminder.set", status="not_wired"),
        TurnAction(name="memory.add", status="ok"),
    ]

    assert lasting_actions(actions) == [created, changed]
    assert lasting_actions([]) == []


def test_keeps_turn_counts_a_row_effect_or_a_memory_write() -> None:
    """Un turno sin texto se guarda con un efecto de fila o con un ``memory.add`` ok (#655)."""
    created = _ok("calendar.create_event", EVENT_ID, "created")
    memory_ack = TurnAction(name="memory.add", status="ok")

    assert keeps_turn([created])
    assert keeps_turn([memory_ack])
    assert keeps_turn([TurnAction(name="calendar.delete_event", status="error"), memory_ack])
    # El acuse de memoria no es un efecto de fila: ``lasting_actions`` lo sigue dejando fuera.
    assert lasting_actions([memory_ack]) == []


def test_keeps_turn_ignores_what_changed_nothing() -> None:
    assert not keeps_turn([])
    assert not keeps_turn([TurnAction(name="memory.add", status="error", code="invalid_arguments")])
    assert not keeps_turn([TurnAction(name="memory.add", status="not_wired")])
    assert not keeps_turn([TurnAction(name="memory.search", status="ok")])
    assert not keeps_turn([TurnAction(name="task.complete_task", status="ok", effect="unchanged")])
    # Creada y borrada en el mismo turno: ningún efecto neto.
    assert not keeps_turn(
        [
            _ok("calendar.create_event", EVENT_ID, "created"),
            _ok("calendar.delete_event", EVENT_ID, "deleted"),
        ]
    )


def test_lasting_actions_nets_the_effects_of_each_row() -> None:
    """Por id queda el efecto neto: lo creado y borrado adentro del registro desaparece."""
    other = str(uuid.UUID(int=3))
    created_then_deleted = [
        _ok("calendar.create_event", EVENT_ID, "created"),
        _ok("calendar.update_event", EVENT_ID, "changed"),
        _ok("calendar.delete_event", EVENT_ID, "deleted"),
    ]
    assert lasting_actions(created_then_deleted) == []

    # Existía antes: cambiada y después borrada, queda solo el borrado.
    deleted = _ok("task.delete_task", TASK_ID, "deleted")
    assert lasting_actions([_ok("task.update_task", TASK_ID, "changed"), deleted]) == [deleted]

    # Creada y después cambiada: una sola alta. Varios cambios: uno solo.
    created = _ok("calendar.create_event", EVENT_ID, "created")
    last_change = _ok("task.complete_task", TASK_ID, "changed")
    assert lasting_actions(
        [
            created,
            _ok("task.update_task", TASK_ID, "changed"),
            _ok("calendar.update_event", EVENT_ID, "changed"),
            last_change,
        ]
    ) == [created, last_change]

    # Sin id no hay con qué juntar: queda tal cual, en su lugar.
    no_id = _ok("calendar.delete_event", None, "deleted")
    assert lasting_actions([no_id, _ok("task.create_task", other, "created")]) == [
        no_id,
        _ok("task.create_task", other, "created"),
    ]


def test_lasting_actions_keeps_the_most_recent_entries() -> None:
    """El registro arrastrado tiene tope: las últimas ``CARRIED_ACTIONS_MAX`` entradas."""
    actions = [
        _ok("task.create_task", str(uuid.UUID(int=100 + i)), "created")
        for i in range(CARRIED_ACTIONS_MAX + 4)
    ]

    assert lasting_actions(actions) == actions[-CARRIED_ACTIONS_MAX:]


def test_lasting_actions_cap_keeps_the_row_touched_last() -> None:
    """Una fila creada al principio y cambiada al final cuenta como tocada al final."""
    early = str(uuid.UUID(int=1))
    others = [
        _ok("task.create_task", str(uuid.UUID(int=200 + i)), "created")
        for i in range(CARRIED_ACTIONS_MAX)
    ]
    created = _ok("calendar.create_event", early, "created")
    changed = _ok("calendar.update_event", early, "changed")

    kept = lasting_actions([created, *others, changed])

    assert len(kept) == CARRIED_ACTIONS_MAX
    assert kept[-1] == created
    assert others[0] not in kept


def test_render_replaced_actions_line() -> None:
    """La línea del contexto del turno: el registro de lo reemplazado, o nada."""
    action = TurnAction(name="calendar.create_event", status="ok", id=EVENT_ID, effect="created")

    line = render_replaced_actions_line([action])

    assert line == f"{REPLACED_ACTIONS_PREFIX}calendar.create_event, ok, creado, id={EVENT_ID}]"
    assert render_replaced_actions_line([]) is None
    # Si el modelo la repite, la saca el mismo filtro que la del historial.
    assert line is not None
    assert is_actions_line(line)
    # No afirma que el efecto siga: la persona pudo deshacerlo fuera del chat.
    assert "sigue hecho" not in line
    assert "verificá" in line
