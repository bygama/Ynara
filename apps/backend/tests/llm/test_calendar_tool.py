"""Tests unitarios de las calendar tools REALES (Fase E, ADR-021).

Sin DB ni red — puramente unitarios. Usan un ``FakeCalendarStore`` que implementa
la misma interfaz que ``CalendarEventStore`` sin tocar Postgres (mismo patrón que
``FakeSemanticStore`` en ``test_memory_tool.py``).

Verifican:
- ``calendar.create_event`` con args válidos llama al store con un ``EventCreate``
  bien armado y devuelve el dict del store.
- Args inválidos (falta campo, tipo incorrecto, extra, epoch numérico, recurrence
  sin time_zone) -> ``invalid_arguments``, NUNCA propaga excepción.
- ``user_id`` no puede inyectarse por argumento (``extra='forbid'``).
- ``calendar.list_events`` con args válidos llama al store y devuelve ``{events}``.
- ``calendar_registry()`` arma un registry con las 2 tools en namespace ``calendar``.
- Los stubs ``CreateEventTool`` / ``ListEventsTool`` (playground observado) SIGUEN
  siendo not_wired (no se rompió la invariante de no-efecto de ADR-019).
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from app.enums import Mode
from app.llm.tools.calendar import (
    ALL_DAY_EVENT_DURATION_MIN,
    DEFAULT_EVENT_DURATION_MIN,
    AgentCreateEventTool,
    AgentListEventsTool,
    CreateEventTool,
    ListEventsTool,
    calendar_registry,
)
from app.schemas.calendar_event import EventCreate

_VALID_START = "2026-06-22T15:00:00-03:00"
_VALID_END = "2026-06-22T16:00:00-03:00"


class FakeCalendarStore:
    """Stub de ``CalendarEventStore`` sin DB."""

    def __init__(
        self,
        *,
        create_result: dict[str, object] | None = None,
        list_result: list[dict[str, object]] | None = None,
        more_after: bool = False,
        cut: bool = False,
    ) -> None:
        self._create_result = create_result or {"id": "ev-fake", "title": "stub"}
        self._list_result = list_result or []
        self._more_after = more_after
        self._cut = cut
        self.create_calls: list[EventCreate] = []
        self.list_calls: list[dict[str, Any]] = []

    async def create_event(self, payload: EventCreate) -> dict[str, object]:
        self.create_calls.append(payload)
        return self._create_result

    async def list_events(
        self, from_dt: datetime, to_dt: datetime, *, limit: int | None = None, tz: str | None = None
    ) -> tuple[list[dict[str, object]], bool]:
        self.list_calls.append({"from_dt": from_dt, "to_dt": to_dt, "limit": limit})
        return self._list_result, self._cut

    async def has_more_events(self, from_dt: datetime, to_dt: datetime) -> bool:
        return self._more_after


# ---------------------------------------------------------------------------
# calendar.create_event (real)
# ---------------------------------------------------------------------------


class TestAgentCreateEvent:
    async def test_valid_args_calls_store_with_event_create(self) -> None:
        store = FakeCalendarStore(create_result={"id": "ev-1", "title": "Reunión"})
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Reunión",
                "start_at": _VALID_START,
                "duration_min": 45,
                "location": "Oficina",
            }
        )

        assert "error" not in result
        assert result == {"id": "ev-1", "title": "Reunión"}
        # El store recibe un EventCreate de dominio con los campos correctos.
        assert len(store.create_calls) == 1
        payload = store.create_calls[0]
        assert isinstance(payload, EventCreate)
        assert payload.title == "Reunión"
        assert payload.duration_min == 45
        assert payload.location == "Oficina"

    async def test_missing_duration_defaults_to_an_hour(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "Clase de yoga", "start_at": _VALID_START})

        assert "error" not in result
        assert store.create_calls[0].duration_min == DEFAULT_EVENT_DURATION_MIN == 60

    async def test_null_duration_defaults_to_an_hour(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "Clase de yoga", "start_at": _VALID_START, "duration_min": None}
        )

        assert "error" not in result
        assert store.create_calls[0].duration_min == 60

    async def test_all_day_without_duration_lasts_a_day(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "Cumpleaños de Ana", "start_at": _VALID_START, "all_day": True}
        )

        assert "error" not in result
        assert store.create_calls[0].duration_min == ALL_DAY_EVENT_DURATION_MIN == 1440

    def test_schema_leaves_duration_optional_and_says_its_defaults(self) -> None:
        schema = AgentCreateEventTool(FakeCalendarStore()).parameters  # type: ignore[arg-type]
        assert schema["required"] == ["title", "start_at"]
        duration = schema["properties"]["duration_min"]  # type: ignore[index]
        assert "60" in duration["description"]
        assert "1440" in duration["description"]

    async def test_minimal_args_ok(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "Mínimo", "start_at": _VALID_START, "duration_min": 30}
        )

        assert "error" not in result
        payload = store.create_calls[0]
        assert payload.mode is None
        assert payload.location is None

    async def test_all_day_event_is_created(self) -> None:
        # El agente puede agendar eventos de día completo (cumpleaños / feriados):
        # ``all_day=true`` se propaga al ``EventCreate`` que recibe el store.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Cumpleaños",
                "start_at": _VALID_START,
                "duration_min": 1440,
                "all_day": True,
            }
        )

        assert "error" not in result
        payload = store.create_calls[0]
        assert payload.all_day is True

    async def test_all_day_defaults_false(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "Normal", "start_at": _VALID_START, "duration_min": 30}
        )

        assert "error" not in result
        assert store.create_calls[0].all_day is False

    async def test_mode_string_is_accepted(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Con modo",
                "start_at": _VALID_START,
                "duration_min": 30,
                "mode": "productividad",
            }
        )

        assert "error" not in result
        assert store.create_calls[0].mode == Mode.PRODUCTIVIDAD

    async def test_missing_title_returns_invalid_arguments(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"start_at": _VALID_START, "duration_min": 30})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_empty_title_returns_invalid_arguments(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "", "start_at": _VALID_START, "duration_min": 30})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_non_positive_duration_returns_invalid_arguments(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": _VALID_START, "duration_min": 0})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_numeric_epoch_start_at_rejected(self) -> None:
        # IsoDatetime rechaza epoch numérico (mismo endurecimiento que los stubs, #38).
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": 1716000000, "duration_min": 30})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_numeric_string_epoch_rejected(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": "1716000000", "duration_min": 30})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_user_id_arg_rejected(self) -> None:
        # user_id NO puede viajar como argumento (extra='forbid'): el store ya está
        # ligado al user_id; pasarlo permitiría agendar para otro usuario.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "user_id": "00000000-0000-0000-0000-000000000000",
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_recurrence_without_time_zone_invalid(self) -> None:
        # Invariante ADR-023: recurrence no vacía exige time_zone (misma regla que EventCreate).
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Recurrente",
                "start_at": _VALID_START,
                "duration_min": 30,
                "recurrence": ["RRULE:FREQ=WEEKLY"],
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_recurrence_with_time_zone_ok(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Recurrente",
                "start_at": _VALID_START,
                "duration_min": 30,
                "recurrence": ["RRULE:FREQ=WEEKLY"],
                "time_zone": "America/Argentina/Buenos_Aires",
            }
        )

        assert "error" not in result
        assert store.create_calls[0].recurrence == ["RRULE:FREQ=WEEKLY"]

    async def test_title_over_max_length_rejected(self) -> None:
        # Cota LLM-fed: title ≤ 200. Un título de 50KB no debe llegar al store.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "x" * 201, "start_at": _VALID_START, "duration_min": 30}
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_location_over_max_length_rejected(self) -> None:
        # Cota LLM-fed: location ≤ 500.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "location": "y" * 501,
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_time_zone_over_max_length_rejected(self) -> None:
        # Cota LLM-fed: time_zone ≤ 64.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "time_zone": "z" * 65,
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_invalid_iana_time_zone_rejected(self) -> None:
        # FIX 1: time_zone debe ser un identificador IANA real, no cualquier string.
        # "UTC+3" / "horario de verano" / etc. no son identificadores IANA válidos.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "time_zone": "UTC+3",
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_valid_iana_time_zone_accepted(self) -> None:
        # FIX 1: identificadores IANA reales deben seguir siendo aceptados.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "time_zone": "America/Argentina/Buenos_Aires",
            }
        )

        assert "error" not in result
        assert store.create_calls[0].time_zone == "America/Argentina/Buenos_Aires"

    async def test_time_zone_none_is_accepted(self) -> None:
        # FIX 1: time_zone=None (ausente) sigue siendo válido (campo opcional).
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": _VALID_START, "duration_min": 30})

        assert "error" not in result
        assert store.create_calls[0].time_zone is None

    async def test_recurrence_with_valid_iana_time_zone_ok(self) -> None:
        # FIX 1 + invariante ADR-023: recurrence con time_zone IANA válido pasa ambas
        # validaciones (field_validator + model_validator de recurrencia).
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Recurrente",
                "start_at": _VALID_START,
                "duration_min": 30,
                "recurrence": ["RRULE:FREQ=WEEKLY"],
                "time_zone": "Europe/Madrid",
            }
        )

        assert "error" not in result
        assert store.create_calls[0].time_zone == "Europe/Madrid"

    async def test_error_message_does_not_leak_invalid_time_zone_value(self) -> None:
        # regla #4: el mensaje de invalid_time_zone no vuelca el valor del usuario.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "time_zone": "zona-secreta-del-usuario",
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert "zona-secreta-del-usuario" not in result["error"]["message"]  # type: ignore[index]

    async def test_duration_over_max_rejected(self) -> None:
        # Cota LLM-fed: duration_min ≤ 43200 (un mes en minutos). Evita una duración absurda.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": _VALID_START, "duration_min": 43201})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_duration_at_max_ok(self) -> None:
        # El borde superior (43200) sigue siendo válido.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": _VALID_START, "duration_min": 43200})

        assert "error" not in result
        assert store.create_calls[0].duration_min == 43200

    async def test_recurrence_over_max_items_rejected(self) -> None:
        # Cota LLM-fed: recurrence ≤ 50 ítems. Una lista gigante no debe llegar a la DB.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "recurrence": ["RRULE:FREQ=DAILY"] * 51,
                "time_zone": "America/Argentina/Buenos_Aires",
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_recurrence_item_over_max_length_rejected(self) -> None:
        # Cota LLM-fed: cada ítem de recurrence ≤ 500 chars.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "x",
                "start_at": _VALID_START,
                "duration_min": 30,
                "recurrence": ["R" * 501],
                "time_zone": "America/Argentina/Buenos_Aires",
            }
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.create_calls

    async def test_error_message_does_not_leak_user_value(self) -> None:
        # regla #4: el mensaje no vuelca el valor recibido del usuario.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store)  # type: ignore[arg-type]

        result = await tool.execute(
            {"title": "x", "start_at": "secreto-del-usuario", "duration_min": 30}
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert "secreto-del-usuario" not in result["error"]["message"]  # type: ignore[index]


class TestNaiveDatetimeInUserZone:
    """Una fecha sin offset es hora local del usuario (``tz``), no UTC ni la del servidor."""

    async def test_naive_start_at_takes_the_user_zone(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store, tz="America/Argentina/Buenos_Aires")  # type: ignore[arg-type]

        result = await tool.execute({"title": "Tomar agua", "start_at": "2026-12-09T10:00:00"})

        assert "error" not in result
        start_at = store.create_calls[0].start_at
        assert start_at.utcoffset() is not None
        # 10:00 en Argentina son las 13:00 UTC.
        assert start_at == datetime(2026, 12, 9, 13, 0, tzinfo=UTC)

    async def test_naive_start_at_takes_the_event_zone_over_the_users(self) -> None:
        # «Los lunes a las 10, hora de Madrid»: la hora es de Madrid, no del usuario.
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store, tz="America/Argentina/Buenos_Aires")  # type: ignore[arg-type]

        result = await tool.execute(
            {
                "title": "Clase",
                "start_at": "2026-12-09T10:00:00",
                "time_zone": "Europe/Madrid",
                "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
            }
        )

        assert "error" not in result
        # 10:00 en Madrid (invierno, +01:00) son las 09:00 UTC.
        assert store.create_calls[0].start_at == datetime(2026, 12, 9, 9, 0, tzinfo=UTC)

    async def test_invalid_user_zone_leaves_the_naive_time_without_breaking(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store, tz="No/Existe")  # type: ignore[arg-type]

        result = await tool.execute({"title": "x", "start_at": "2026-12-09T10:00:00"})

        assert "error" not in result

    async def test_start_at_with_offset_is_kept(self) -> None:
        store = FakeCalendarStore()
        tool = AgentCreateEventTool(store, tz="Europe/Madrid")  # type: ignore[arg-type]

        await tool.execute({"title": "Reunión", "start_at": _VALID_START})

        assert store.create_calls[0].start_at == datetime.fromisoformat(_VALID_START)

    async def test_naive_window_takes_the_user_zone(self) -> None:
        store = FakeCalendarStore()
        tool = AgentListEventsTool(store, tz="America/Argentina/Buenos_Aires")  # type: ignore[arg-type]

        await tool.execute({"from_dt": "2026-12-09T00:00:00", "to_dt": "2026-12-10T00:00:00"})

        call = store.list_calls[0]
        assert call["from_dt"] == datetime(2026, 12, 9, 3, 0, tzinfo=UTC)
        assert call["to_dt"] == datetime(2026, 12, 10, 3, 0, tzinfo=UTC)

    async def test_registry_passes_the_zone_to_its_tools(self) -> None:
        store = FakeCalendarStore()
        reg = calendar_registry(store, tz="America/Argentina/Buenos_Aires")  # type: ignore[arg-type]

        await reg.execute(
            "calendar.create_event", {"title": "Tomar agua", "start_at": "2026-12-09T10:00:00"}
        )

        assert store.create_calls[0].start_at == datetime(2026, 12, 9, 13, 0, tzinfo=UTC)


# ---------------------------------------------------------------------------
# calendar.list_events (real)
# ---------------------------------------------------------------------------


class TestAgentListEvents:
    async def test_valid_args_calls_store_and_returns_events(self) -> None:
        store = FakeCalendarStore(list_result=[{"id": "ev-1"}, {"id": "ev-2"}])
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START, "to_dt": _VALID_END})

        assert "error" not in result
        assert result == {"events": [{"id": "ev-1"}, {"id": "ev-2"}]}
        assert len(store.list_calls) == 1
        # La tool del agente acota el listado (cap defensivo del context window).
        from app.llm.tools.base import AGENT_LIST_RESULT_LIMIT

        assert store.list_calls[0]["limit"] == AGENT_LIST_RESULT_LIMIT

    async def test_says_when_there_are_events_after_the_window(self) -> None:
        # Buscaba una semana y decía «no tenés ese turno» de uno de la siguiente.
        store = FakeCalendarStore(list_result=[{"id": "ev-1"}], more_after=True)
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START, "to_dt": _VALID_END})

        assert result["events"] == [{"id": "ev-1"}]
        assert "buscalo hasta un año más adelante" in str(result["note"])
        assert "No se revisó" not in str(result["note"])

    async def test_says_first_that_it_did_not_check_everything(self) -> None:
        store = FakeCalendarStore(cut=True, more_after=True)
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START, "to_dt": _VALID_END})

        assert result["events"] == []
        note = str(result["note"])
        assert "no digas que no existe" in note
        assert note.index("No se revisó") < note.index("Hay eventos después")

    async def test_missing_to_dt_returns_invalid_arguments(self) -> None:
        store = FakeCalendarStore()
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_arg_rejected(self) -> None:
        store = FakeCalendarStore()
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START, "to_dt": _VALID_END, "user_id": "x"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_from_dt_after_to_dt_rejected(self) -> None:
        # Ventana invertida: from_dt > to_dt -> invalid_arguments, no llega al store.
        store = FakeCalendarStore()
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_END, "to_dt": _VALID_START})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.list_calls

    async def test_from_dt_equals_to_dt_rejected(self) -> None:
        # Ventana de ancho cero: from_dt == to_dt -> invalid_arguments.
        store = FakeCalendarStore()
        tool = AgentListEventsTool(store)  # type: ignore[arg-type]

        result = await tool.execute({"from_dt": _VALID_START, "to_dt": _VALID_START})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert not store.list_calls


# ---------------------------------------------------------------------------
# calendar_registry
# ---------------------------------------------------------------------------


class TestCalendarRegistry:
    def test_registry_has_the_calendar_tools(self) -> None:
        store = FakeCalendarStore()
        registry = calendar_registry(store)  # type: ignore[arg-type]

        specs = registry.specs_for(["calendar"])
        names = {s.name for s in specs}

        assert names == {
            "calendar.create_event",
            "calendar.list_events",
            "calendar.update_event",
            "calendar.delete_event",
        }

    def test_registry_no_specs_without_calendar_namespace(self) -> None:
        store = FakeCalendarStore()
        registry = calendar_registry(store)  # type: ignore[arg-type]

        assert registry.specs_for(["reminder"]) == []

    def test_all_specs_have_object_schema_without_docstring(self) -> None:
        store = FakeCalendarStore()
        registry = calendar_registry(store)  # type: ignore[arg-type]

        for spec in registry.specs_for(["calendar"]):
            assert spec.parameters["type"] == "object"
            assert "properties" in spec.parameters
            # El docstring del modelo Pydantic NO se filtra como description top-level.
            assert "description" not in spec.parameters

    async def test_registry_execute_create_via_registry(self) -> None:
        store = FakeCalendarStore(create_result={"id": "ev-via-reg"})
        registry = calendar_registry(store)  # type: ignore[arg-type]

        result = await registry.execute(
            "calendar.create_event",
            {"title": "x", "start_at": _VALID_START, "duration_min": 30},
        )

        assert "error" not in result
        assert result == {"id": "ev-via-reg"}

    def test_tool_names_are_snake_case_namespace_action(self) -> None:
        store = FakeCalendarStore()
        registry = calendar_registry(store)  # type: ignore[arg-type]
        for spec in registry.specs_for(["calendar"]):
            assert re.match(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$", spec.name), spec.name


# ---------------------------------------------------------------------------
# Invariante de no-efecto (ADR-019): los STUBS del default siguen not_wired
# ---------------------------------------------------------------------------


class TestStubsStillNotWired:
    """La Fase E NO debe romper la invariante de no-efecto del playground observado.

    ``CreateEventTool`` / ``ListEventsTool`` (los del ``default_registry()``) deben
    seguir devolviendo ``not_wired`` (stubs sin efecto), independientes de las tools
    reales. Si esto se rompe, el playground observado (ADR-019 D2) tendría efecto.
    """

    async def test_stub_create_event_still_not_wired(self) -> None:
        result = await CreateEventTool().execute(
            {"title": "x", "start": _VALID_START, "end": _VALID_END}
        )
        assert result["status"] == "not_wired"

    async def test_stub_list_events_still_not_wired(self) -> None:
        result = await ListEventsTool().execute({"from_dt": _VALID_START, "to_dt": _VALID_END})
        assert result["status"] == "not_wired"
