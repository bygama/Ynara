"""Tests Pydantic puros (sin DB) de los schemas del dominio TAREAS (Fase D1).

Cubre ``TaskOut`` / ``TaskCreate`` / ``TaskPatch`` (en ``app/schemas/task.py``) y el
envelope ``TasksResponse`` (``app/schemas/task_api.py``).

Espeja el contrato de ``packages/shared-schemas/src/today.ts`` ("Pydantic gana, Zod
sigue"): mismos campos, mismas validaciones (``title`` min 1, ``duration_min`` > 0 y
nullable, ``scheduled_at`` nullable). A diferencia de Agenda NO hay invariante entre
campos.

GOTCHA STRICT (mismo que el resto de schemas Ynara): ``YnaraBaseModel`` usa
``strict=True``. Bajo construcción Python/dict los timestamps deben ser ``datetime``
reales y los ids ``UUID`` reales; el path JSON (``model_validate_json``) sí coerciona
los wire types (str ISO → datetime, str UUID → UUID), que es como entra el body real.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.enums import Mode, TaskPriority, TaskStatus
from app.schemas.task import TaskCreate, TaskOut, TaskPatch, TaskReorder
from app.schemas.task_api import TasksResponse


def _out_kwargs() -> dict[str, object]:
    """Kwargs válidos (tipos concretos, strict-friendly) para un ``TaskOut``."""
    return {
        "id": uuid4(),
        "title": "Llamar al dentista",
        "status": TaskStatus.PENDING,
        "scheduled_at": datetime(2026, 6, 22, 14, 0, 0, tzinfo=UTC),
        "duration_min": 45,
    }


# ---------- TaskOut ----------


class TestTaskOut:
    def test_valid_construction_from_dict(self) -> None:
        kwargs = _out_kwargs()
        task = TaskOut.model_validate(kwargs)
        assert task.id == kwargs["id"]
        assert task.title == "Llamar al dentista"
        assert task.status == TaskStatus.PENDING
        assert task.duration_min == 45

    def test_json_serialization_has_expected_fields(self) -> None:
        """El wire shape NO incluye user_id / created_at / updated_at."""
        task = TaskOut.model_validate(_out_kwargs())
        data = task.model_dump(mode="json")
        assert set(data) == {
            "id",
            "title",
            "status",
            "scheduled_at",
            "duration_min",
            "mode",
            "priority",
            "completed_at",
            "position",
        }
        assert "user_id" not in data
        assert "created_at" not in data
        assert "updated_at" not in data
        # StrEnum por su .value.
        assert data["status"] == TaskStatus.PENDING.value == "pending"

    def test_mode_and_priority_default_for_old_dicts(self) -> None:
        """Un dict anterior a las columnas (sin mode/priority) sigue validando."""
        task = TaskOut.model_validate(_out_kwargs())
        assert task.mode is None
        assert task.priority is TaskPriority.NORMAL
        assert task.model_dump(mode="json")["priority"] == "normal"

    def test_mode_and_priority_round_trip(self) -> None:
        kwargs = {**_out_kwargs(), "mode": Mode.ESTUDIO, "priority": TaskPriority.ALTA}
        data = TaskOut.model_validate(kwargs).model_dump(mode="json")
        assert data["mode"] == "estudio"
        assert data["priority"] == "alta"

    def test_json_roundtrip(self) -> None:
        task = TaskOut.model_validate(_out_kwargs())
        restored = TaskOut.model_validate_json(task.model_dump_json())
        assert restored == task

    @pytest.mark.parametrize("st", list(TaskStatus))
    def test_all_statuses_accepted(self, st: TaskStatus) -> None:
        kwargs = _out_kwargs()
        kwargs["status"] = st
        task = TaskOut.model_validate(kwargs)
        assert task.status == st

    def test_scheduled_at_nullable(self) -> None:
        kwargs = _out_kwargs()
        kwargs["scheduled_at"] = None
        task = TaskOut.model_validate(kwargs)
        assert task.scheduled_at is None

    def test_duration_min_nullable(self) -> None:
        kwargs = _out_kwargs()
        kwargs["duration_min"] = None
        task = TaskOut.model_validate(kwargs)
        assert task.duration_min is None

    def test_empty_title_rejected(self) -> None:
        kwargs = _out_kwargs()
        kwargs["title"] = ""
        with pytest.raises(ValidationError):
            TaskOut.model_validate(kwargs)

    def test_non_positive_duration_rejected(self) -> None:
        kwargs = _out_kwargs()
        kwargs["duration_min"] = 0
        with pytest.raises(ValidationError):
            TaskOut.model_validate(kwargs)

    def test_extra_field_rejected(self) -> None:
        kwargs = _out_kwargs()
        kwargs["user_id"] = uuid4()  # no es campo del Out: extra=forbid lo rechaza.
        with pytest.raises(ValidationError):
            TaskOut.model_validate(kwargs)

    def test_json_mode_coerces_wire_types(self) -> None:
        """Vía JSON (path real del wire) str ISO/UUID/enum se coercionan."""
        tid = uuid4()
        payload = {
            "id": str(tid),
            "title": "Estudiar",
            "status": "done",
            "scheduled_at": "2026-06-22T09:00:00+00:00",
            "duration_min": 30,
        }
        task = TaskOut.model_validate_json(json.dumps(payload))
        assert task.id == tid
        assert task.status == TaskStatus.DONE
        assert isinstance(task.scheduled_at, datetime)


# ---------- TaskCreate ----------


class TestTaskCreate:
    def test_minimal_valid(self) -> None:
        """Form mínimo (solo title): scheduled_at/duration_min defaultean a null."""
        create = TaskCreate.model_validate_json(json.dumps({"title": "Mínimo"}))
        assert create.title == "Mínimo"
        assert create.scheduled_at is None
        assert create.duration_min is None
        assert create.mode is None
        assert create.priority is TaskPriority.NORMAL
        # status NO es campo del create (lo fija el server).
        assert not hasattr(create, "status")

    def test_status_not_accepted(self) -> None:
        """``status`` no es seteable desde el body (extra=forbid)."""
        payload = {"title": "x", "status": "done"}
        with pytest.raises(ValidationError):
            TaskCreate.model_validate_json(json.dumps(payload))

    def test_with_schedule_ok(self) -> None:
        payload = {
            "title": "Reunión",
            "scheduled_at": "2026-06-22T14:00:00+00:00",
            "duration_min": 45,
        }
        create = TaskCreate.model_validate_json(json.dumps(payload))
        assert create.duration_min == 45
        assert isinstance(create.scheduled_at, datetime)

    @pytest.mark.parametrize("bad_duration", [0, -1])
    def test_non_positive_duration_rejected(self, bad_duration: int) -> None:
        payload = {"title": "x", "duration_min": bad_duration}
        with pytest.raises(ValidationError):
            TaskCreate.model_validate_json(json.dumps(payload))

    def test_empty_title_rejected(self) -> None:
        with pytest.raises(ValidationError):
            TaskCreate.model_validate_json(json.dumps({"title": ""}))

    def test_mode_and_priority_accepted(self) -> None:
        payload = {"title": "Repasar", "mode": "estudio", "priority": "alta"}
        create = TaskCreate.model_validate(payload)
        assert create.mode is Mode.ESTUDIO
        assert create.priority is TaskPriority.ALTA

    def test_title_and_duration_caps(self) -> None:
        """Título hasta 200 caracteres (por code point) y duración hasta 30 días."""
        ok = TaskCreate.model_validate({"title": "🧉" * 200, "duration_min": 43200})
        assert ok.duration_min == 43200
        with pytest.raises(ValidationError):
            TaskCreate.model_validate({"title": "x" * 201})
        with pytest.raises(ValidationError):
            TaskCreate.model_validate({"title": "x", "duration_min": 43201})

    def test_task_out_reads_a_longer_old_title(self) -> None:
        """El tope es de entrada: una fila vieja más larga se sigue pudiendo leer."""
        task = TaskOut.model_validate({**_out_kwargs(), "title": "x" * 300})
        assert len(task.title) == 300

    @pytest.mark.parametrize(
        "payload",
        [
            {"title": "x", "priority": "urgente"},  # fuera del enum.
            {"title": "x", "mode": "trabajo"},  # no es un modo.
            {"title": "x", "priority": None},  # la columna es NOT NULL.
        ],
    )
    def test_invalid_mode_or_priority_rejected(self, payload: dict[str, object]) -> None:
        with pytest.raises(ValidationError):
            TaskCreate.model_validate(payload)


# ---------- TaskPatch ----------


class TestTaskPatch:
    def test_empty_body_rejected(self) -> None:
        """Un patch sin campos no cambia nada: 422 (antes, por ``status`` requerido)."""
        with pytest.raises(ValidationError):
            TaskPatch.model_validate({})

    def test_status_only_is_still_the_toggle(self) -> None:
        """``{"status": ...}`` solo (``useToggleTask`` y mobile) sigue valiendo."""
        patch = TaskPatch.model_validate({"status": "done"})
        assert patch.model_dump(exclude_unset=True) == {"status": TaskStatus.DONE}

    def test_partial_fields_only_carry_what_was_sent(self) -> None:
        patch = TaskPatch.model_validate({"title": "Corregido", "priority": "alta"})
        assert patch.model_dump(exclude_unset=True) == {
            "title": "Corregido",
            "priority": TaskPriority.ALTA,
        }

    @pytest.mark.parametrize("field", ["scheduled_at", "mode"])
    def test_nullable_fields_can_be_cleared(self, field: str) -> None:
        """``null`` en ``scheduled_at`` (sin horario) o ``mode`` (transversal) limpia."""
        patch = TaskPatch.model_validate({field: None})
        assert patch.model_dump(exclude_unset=True) == {field: None}

    @pytest.mark.parametrize("field", ["status", "title", "priority"])
    def test_not_null_fields_reject_null(self, field: str) -> None:
        """Las columnas NOT NULL: ``null`` es 422, no un 500 de la base."""
        with pytest.raises(ValidationError) as exc_info:
            TaskPatch.model_validate({field: None})
        assert exc_info.value.errors()[0]["type"] == "task_patch_null"

    def test_patch_title_capped(self) -> None:
        with pytest.raises(ValidationError):
            TaskPatch.model_validate({"title": "x" * 201})
        assert TaskPatch.model_validate({"title": "x" * 200}).title == "x" * 200

    def test_reschedule_via_json(self) -> None:
        """«Pasar a mañana»: ``scheduled_at`` ISO del wire a datetime."""
        patch = TaskPatch.model_validate_json(
            json.dumps({"scheduled_at": "2026-12-13T09:00:00-03:00"})
        )
        assert isinstance(patch.scheduled_at, datetime)

    def test_patch_status_accepted_via_json(self) -> None:
        """Vía JSON (path real del wire): strict=True coerciona str→enum por JSON."""
        patch = TaskPatch.model_validate_json(json.dumps({"status": "done"}))
        assert patch.status == TaskStatus.DONE

    @pytest.mark.parametrize("st", list(TaskStatus))
    def test_all_statuses_accepted(self, st: TaskStatus) -> None:
        patch = TaskPatch.model_validate_json(json.dumps({"status": st.value}))
        assert patch.status == st

    def test_extra_field_rejected(self) -> None:
        with pytest.raises(ValidationError):
            TaskPatch.model_validate_json(json.dumps({"status": "done", "duration_min": 5}))

    def test_invalid_status_rejected(self) -> None:
        with pytest.raises(ValidationError):
            TaskPatch.model_validate_json(json.dumps({"status": "garbage"}))


# ---------- TasksResponse ----------


class TestTasksResponse:
    def test_valid_empty(self) -> None:
        resp = TasksResponse.model_validate({"items": [], "total": 0})
        assert resp.items == []
        assert resp.total == 0

    def test_valid_with_items(self) -> None:
        t1 = TaskOut.model_validate(_out_kwargs())
        t2 = TaskOut.model_validate(_out_kwargs())
        resp = TasksResponse.model_validate({"items": [t1, t2], "total": 5})
        assert len(resp.items) == 2
        assert resp.total == 5

    def test_json_serialization_shape(self) -> None:
        t1 = TaskOut.model_validate(_out_kwargs())
        resp = TasksResponse.model_validate({"items": [t1], "total": 1})
        data = resp.model_dump(mode="json")
        assert set(data) == {"items", "total"}
        assert isinstance(data["items"], list)
        assert "user_id" not in data["items"][0]

    def test_items_built_from_dicts(self) -> None:
        resp = TasksResponse.model_validate({"items": [_out_kwargs()], "total": 1})
        assert isinstance(resp.items[0], TaskOut)

    def test_json_roundtrip(self) -> None:
        t1 = TaskOut.model_validate(_out_kwargs())
        resp = TasksResponse.model_validate({"items": [t1], "total": 3})
        restored = TasksResponse.model_validate_json(resp.model_dump_json())
        assert restored == resp

    def test_total_required(self) -> None:
        with pytest.raises(ValidationError):
            TasksResponse.model_validate({"items": []})

    def test_extra_field_rejected(self) -> None:
        with pytest.raises(ValidationError):
            TasksResponse.model_validate({"items": [], "total": 0, "page": 1})


# ---------- TaskReorder ----------


class TestTaskReorder:
    def test_keeps_the_order(self) -> None:
        ids = [uuid4(), uuid4()]
        assert TaskReorder.model_validate({"ids": [str(i) for i in ids]}).ids == ids

    def test_rejects_empty_repeated_too_many_and_other_fields(self) -> None:
        one = str(uuid4())
        for body in (
            {"ids": []},
            {"ids": [one, one.upper()]},
            {"ids": [str(uuid4()) for _ in range(201)]},
            {"ids": ["1"]},
            {"ids": [one], "user_id": one},
        ):
            with pytest.raises(ValidationError):
                TaskReorder.model_validate(body)


def test_a_null_character_in_the_title_is_a_422() -> None:
    for model in (TaskCreate, TaskPatch):
        with pytest.raises(ValidationError, match="text_nul"):
            model.model_validate({"title": "pan\x00"})
