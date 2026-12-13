"""Tests unitarios de la tool ``memory.*`` (M7).

Sin DB ni red — puramente unitarios. Usan un ``FakeSemanticStore`` que
implementa la misma interfaz que ``SemanticMemoryStore`` sin tocar Postgres.

Verifican:
- ``memory.search`` con args validos llama al store y devuelve resultados.
- ``memory.add`` acusa recibo (``status: "ok"``); la escritura real es async (MEMORY.md regla #2).
- ``layer`` alucinado/omitido se normaliza a ``'semantic'`` (BeforeValidator tolerante).
- Args invalidos (falta campo, tipo incorrecto, extra) -> ``invalid_arguments``.
- ``memory.update`` / ``memory.delete`` con store que devuelve None/False -> ``not_found``.
- ``memory_registry()`` construye un registry con las 4 tools en namespace ``memory``.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.enums import AuditOperation, MemoryLayer, Mode
from app.llm.tools.memory import (
    MEMORY_PAUSED_CODE,
    MemoryAddTool,
    MemoryDeleteTool,
    MemorySearchTool,
    MemoryUpdateTool,
    memory_registry,
)
from app.memory.hashing import compute_record_hash
from app.schemas.memory import SemanticMemoryOut

# ---------------------------------------------------------------------------
# Helpers / fixtures
# ---------------------------------------------------------------------------

_USER_ID = uuid4()
_MEM_ID = uuid4()

_NOW = datetime(2026, 5, 30, 12, 0, 0, tzinfo=UTC)


def _make_out(
    content: str = "recuerdo de prueba",
    memory_id: UUID | None = None,
) -> SemanticMemoryOut:
    return SemanticMemoryOut(
        id=memory_id or _MEM_ID,
        user_id=_USER_ID,
        content=content,
        importance=50,
        source_session_id=None,
        created_at=_NOW,
        updated_at=_NOW,
    )


class FakeSemanticStore:
    """Stub de ``SemanticMemoryStore`` sin DB."""

    def __init__(
        self,
        *,
        search_results: list[SemanticMemoryOut] | None = None,
        update_result: SemanticMemoryOut | None = None,
        delete_result: bool = True,
    ) -> None:
        self._search_results = search_results or []
        self._update_result = update_result
        self._delete_result = delete_result

        # Registro de llamadas para asserts
        self.search_calls: list[dict[str, Any]] = []
        self.update_calls: list[dict[str, Any]] = []
        self.delete_calls: list[dict[str, Any]] = []

    async def search(self, query: str, limit: int = 5) -> list[SemanticMemoryOut]:
        self.search_calls.append({"query": query, "limit": limit})
        return self._search_results[:limit]

    async def update(self, memory_id: UUID, content: str) -> SemanticMemoryOut | None:
        self.update_calls.append({"memory_id": memory_id, "content": content})
        return self._update_result

    async def delete(self, memory_id: UUID) -> bool:
        self.delete_calls.append({"memory_id": memory_id})
        return self._delete_result


# ---------------------------------------------------------------------------
# memory.search
# ---------------------------------------------------------------------------


class TestMemorySearch:
    async def test_valid_args_calls_store_and_returns_results(self) -> None:
        out = _make_out("hecho semántico A")
        store = FakeSemanticStore(search_results=[out])
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "hecho A", "limit": 3})

        assert "error" not in result
        assert "results" in result
        assert len(result["results"]) == 1  # type: ignore[arg-type]
        assert store.search_calls[0] == {"query": "hecho A", "limit": 3}

    async def test_default_limit_is_five(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        await tool.execute({"query": "test"})

        assert store.search_calls[0]["limit"] == 5

    async def test_results_are_json_serializable(self) -> None:
        out = _make_out()
        store = FakeSemanticStore(search_results=[out])
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "q"})
        first = result["results"][0]  # type: ignore[index]

        # id debe estar presente y ser string
        assert isinstance(first["id"], str)
        assert first["content"] == "recuerdo de prueba"
        assert isinstance(first["importance"], int)
        # user_id, source_session_id, created_at, updated_at NO deben exponerse al modelo
        assert "user_id" not in first
        assert "source_session_id" not in first
        assert "created_at" not in first
        assert "updated_at" not in first

    async def test_missing_query_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"limit": 5})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_limit_too_high_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "test", "limit": 100})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_limit_zero_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "test", "limit": 0})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_arg_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "test", "user_id": "alguien"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_wrong_type_limit_returns_invalid_arguments(self) -> None:
        # strict=True: int estricto, no coerce string -> int
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "test", "limit": "cinco"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_error_message_does_not_leak_user_value(self) -> None:
        store = FakeSemanticStore()
        tool = MemorySearchTool(store)

        result = await tool.execute({"query": "test", "limit": "secreto"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert "secreto" not in result["error"]["message"]  # type: ignore[index]


# ---------------------------------------------------------------------------
# memory.add — acuse de recibo natural (la escritura real es async, MEMORY.md regla #2)
# ---------------------------------------------------------------------------


class TestMemoryAdd:
    async def test_valid_args_acknowledges(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"content": "nuevo hecho", "layer": "semantic"})

        # status "ok" (no "not_wired") + detalle en prosa natural, SIN jerga interna:
        # el viejo stub ("not_wired" / "consolidacion async pendiente (M8)") hacía que
        # el modelo reportara un falso "hubo un error ejecutando la acción".
        assert result["status"] == "ok"
        assert result["action"] == "memory.add"
        assert "not_wired" not in str(result).lower()
        assert "m8" not in str(result["detail"]).lower()  # type: ignore[arg-type]

    async def test_add_does_not_write_synchronously(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        await tool.execute({"content": "x", "layer": "semantic"})

        # La escritura síncrona nunca toca el store (la hace el worker async).
        assert not hasattr(store, "add_calls")

    async def test_with_importance_acknowledges(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute(
            {"content": "hecho importante", "layer": "semantic", "importance": 80}
        )

        assert result["status"] == "ok"

    async def test_hallucinated_layer_value_is_tolerated(self) -> None:
        """Regresión (#259): el modelo alucina valores de ``layer``
        ('personal', 'base', etc.) que el ``Literal['semantic']`` rechazaba con
        ``invalid_arguments``, haciendo que el agente le reportara al usuario un
        FALSO 'no pude guardar' (la escritura real la hace el worker async, no esta
        tool). Ahora cualquier ``layer`` se normaliza a 'semantic' y la tool ACUSA
        recibo (``status: "ok"``) en vez de fallar — que ``status`` no sea
        ``invalid_arguments`` es la prueba de que la coerción ocurrió."""
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"content": "me llamo Mateo", "layer": "personal"})

        assert result.get("status") == "ok", result

    async def test_layer_episodic_is_coerced_to_semantic(self) -> None:
        """Un ``layer`` no-semantic (episodic/procedural) se normaliza a 'semantic':
        memory.add solo escribe semantic hoy. No falla: acusa recibo (``status: "ok"``)."""
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"content": "algo", "layer": "episodic"})

        assert result.get("status") == "ok", result

    async def test_missing_content_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"layer": "semantic"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_missing_layer_defaults_to_semantic(self) -> None:
        """``layer`` es opcional (default 'semantic'): el modelo puede omitirlo."""
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"content": "algo"})

        # Sin ``layer`` el default 'semantic' aplica: la tool acusa recibo (no falla).
        assert result.get("status") == "ok", result

    async def test_importance_out_of_range_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute({"content": "algo", "layer": "semantic", "importance": 200})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_arg_user_id_returns_invalid_arguments(self) -> None:
        # user_id no debe viajar como argumento (extra='forbid')
        store = FakeSemanticStore()
        tool = MemoryAddTool(store)

        result = await tool.execute(
            {"content": "algo", "layer": "semantic", "user_id": str(_USER_ID)}
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]


# ---------------------------------------------------------------------------
# memory.update
# ---------------------------------------------------------------------------


class TestMemoryUpdate:
    async def test_requires_confirmation_by_default(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(update_result=_make_out("actualizado", memory_id=mem_id))
        tool = MemoryUpdateTool(store)

        for args in (
            {"id": str(mem_id), "content": "actualizado"},
            {"id": str(mem_id), "content": "actualizado", "confirmed": False},
        ):
            result = await tool.execute(args)
            assert result["status"] == "confirmation_required"
            assert result["action"] == "memory.update"
        assert store.update_calls == []

    async def test_non_bool_confirmed_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryUpdateTool(store)

        result = await tool.execute(
            {"id": str(uuid4()), "content": "actualizado", "confirmed": "true"}
        )

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert store.update_calls == []

    async def test_valid_id_and_content_calls_store_when_confirmed(self) -> None:
        mem_id = uuid4()
        out = _make_out("actualizado", memory_id=mem_id)
        store = FakeSemanticStore(update_result=out)
        tool = MemoryUpdateTool(store)

        result = await tool.execute(
            {"id": str(mem_id), "content": "actualizado", "confirmed": True}
        )

        assert "error" not in result
        assert result["content"] == "actualizado"  # type: ignore[index]
        assert store.update_calls[0]["memory_id"] == mem_id
        # Proyeccion (regla #4): el modelo ve solo {id, content, importance}, NUNCA
        # user_id, source_session_id ni timestamps (mismo contrato que memory.search).
        assert result["id"] == str(mem_id)  # type: ignore[index]
        assert "importance" in result
        assert "user_id" not in result
        assert "source_session_id" not in result
        assert "created_at" not in result
        assert "updated_at" not in result

    async def test_store_returns_none_yields_not_found(self) -> None:
        store = FakeSemanticStore(update_result=None)
        audit = AsyncMock()
        tool = MemoryUpdateTool(store, audit_store=audit)

        result = await tool.execute({"id": str(uuid4()), "content": "x", "confirmed": True})

        assert result["error"]["code"] == "not_found"  # type: ignore[index]
        audit.record.assert_not_awaited()

    async def test_update_records_audit_row_when_confirmed(self) -> None:
        mem_id = uuid4()
        out = _make_out("dato nuevo", memory_id=mem_id)
        store = FakeSemanticStore(update_result=out)
        audit = AsyncMock()
        tool = MemoryUpdateTool(store, audit_store=audit, origin_mode=Mode.PRODUCTIVIDAD)

        result = await tool.execute({"id": str(mem_id), "content": "dato nuevo", "confirmed": True})

        assert "error" not in result
        audit.record.assert_awaited_once_with(
            operation=AuditOperation.UPDATE,
            target_layer=MemoryLayer.SEMANTIC,
            target_id=mem_id,
            record_hash=compute_record_hash("dato nuevo"),
            origin_mode=Mode.PRODUCTIVIDAD,
            origin_tool="memory.update",
            sensitive=False,
        )

    async def test_update_does_not_audit_when_confirmation_required(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(update_result=_make_out("x", memory_id=mem_id))
        audit = AsyncMock()
        tool = MemoryUpdateTool(store, audit_store=audit)

        result = await tool.execute({"id": str(mem_id), "content": "x"})

        assert result["status"] == "confirmation_required"
        audit.record.assert_not_awaited()

    async def test_invalid_uuid_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryUpdateTool(store)

        result = await tool.execute({"id": "no-es-uuid", "content": "x"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_missing_content_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryUpdateTool(store)

        result = await tool.execute({"id": str(uuid4())})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_missing_id_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryUpdateTool(store)

        result = await tool.execute({"content": "algo"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_arg_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryUpdateTool(store)

        result = await tool.execute({"id": str(uuid4()), "content": "algo", "importance": 50})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]


# ---------------------------------------------------------------------------
# memory.delete
# ---------------------------------------------------------------------------


class TestMemoryDelete:
    async def test_requires_confirmation_by_default(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(delete_result=True)
        tool = MemoryDeleteTool(store)

        for args in (
            {"id": str(mem_id)},
            {"id": str(mem_id), "confirmed": False},
        ):
            result = await tool.execute(args)
            assert result["status"] == "confirmation_required"
            assert result["action"] == "memory.delete"
        assert store.delete_calls == []

    async def test_non_bool_confirmed_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryDeleteTool(store)

        result = await tool.execute({"id": str(uuid4()), "confirmed": "true"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]
        assert store.delete_calls == []

    async def test_valid_id_calls_store_and_returns_deleted_when_confirmed(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(delete_result=True)
        tool = MemoryDeleteTool(store)

        result = await tool.execute({"id": str(mem_id), "confirmed": True})

        assert "error" not in result
        assert result["deleted"] is True  # type: ignore[index]
        assert store.delete_calls[0]["memory_id"] == mem_id

    async def test_store_returns_false_yields_not_found(self) -> None:
        store = FakeSemanticStore(delete_result=False)
        audit = AsyncMock()
        tool = MemoryDeleteTool(store, audit_store=audit)

        result = await tool.execute({"id": str(uuid4()), "confirmed": True})

        assert result["error"]["code"] == "not_found"  # type: ignore[index]
        audit.record.assert_not_awaited()

    async def test_delete_records_audit_row_when_confirmed(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(delete_result=True)
        audit = AsyncMock()
        tool = MemoryDeleteTool(store, audit_store=audit, origin_mode=Mode.MEMORIA)

        result = await tool.execute({"id": str(mem_id), "confirmed": True})

        assert result == {"deleted": True, "id": str(mem_id)}
        audit.record.assert_awaited_once_with(
            operation=AuditOperation.DELETE,
            target_layer=MemoryLayer.SEMANTIC,
            target_id=mem_id,
            record_hash=compute_record_hash(str(mem_id)),
            origin_mode=Mode.MEMORIA,
            origin_tool="memory.delete",
            sensitive=False,
        )

    async def test_delete_does_not_audit_when_confirmation_required(self) -> None:
        mem_id = uuid4()
        store = FakeSemanticStore(delete_result=True)
        audit = AsyncMock()
        tool = MemoryDeleteTool(store, audit_store=audit)

        result = await tool.execute({"id": str(mem_id)})

        assert result["status"] == "confirmation_required"
        audit.record.assert_not_awaited()

    async def test_invalid_uuid_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryDeleteTool(store)

        result = await tool.execute({"id": "no-es-uuid"})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_missing_id_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryDeleteTool(store)

        result = await tool.execute({})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]

    async def test_extra_arg_returns_invalid_arguments(self) -> None:
        store = FakeSemanticStore()
        tool = MemoryDeleteTool(store)

        result = await tool.execute({"id": str(uuid4()), "user_id": str(_USER_ID)})

        assert result["error"]["code"] == "invalid_arguments"  # type: ignore[index]


# ---------------------------------------------------------------------------
# memory_registry
# ---------------------------------------------------------------------------


class TestMemoryRegistry:
    def test_registry_has_four_memory_tools(self) -> None:
        store = FakeSemanticStore()
        registry = memory_registry(store)  # type: ignore[arg-type]

        specs = registry.specs_for(["memory"])
        names = {s.name for s in specs}

        assert names == {
            "memory.search",
            "memory.add",
            "memory.update",
            "memory.delete",
        }

    def test_registry_no_specs_without_memory_namespace(self) -> None:
        store = FakeSemanticStore()
        registry = memory_registry(store)  # type: ignore[arg-type]

        assert registry.specs_for(["calendar"]) == []

    def test_all_specs_have_object_schema(self) -> None:
        store = FakeSemanticStore()
        registry = memory_registry(store)  # type: ignore[arg-type]

        for spec in registry.specs_for(["memory"]):
            assert spec.parameters["type"] == "object"
            assert "properties" in spec.parameters

    def test_schemas_omit_model_docstring(self) -> None:
        store = FakeSemanticStore()
        registry = memory_registry(store)  # type: ignore[arg-type]

        for spec in registry.specs_for(["memory"]):
            assert "description" not in spec.parameters

    async def test_registry_execute_search_via_registry(self) -> None:
        out = _make_out("via registry")
        store = FakeSemanticStore(search_results=[out])
        registry = memory_registry(store)  # type: ignore[arg-type]

        result = await registry.execute("memory.search", {"query": "test"})

        assert "error" not in result
        assert len(result["results"]) == 1  # type: ignore[arg-type]

    async def test_registry_execute_unknown_tool_returns_error(self) -> None:
        store = FakeSemanticStore()
        registry = memory_registry(store)  # type: ignore[arg-type]

        result = await registry.execute("memory.unknown", {})

        assert result["error"]["code"] == "unknown_tool"  # type: ignore[index]

    @pytest.mark.parametrize(
        "name",
        ["memory.search", "memory.add", "memory.update", "memory.delete"],
    )
    def test_tool_name_format(self, name: str) -> None:
        import re

        assert re.match(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$", name)


# ---------------------------------------------------------------------------
# memory_registry con la memoria en pausa (B9)
# ---------------------------------------------------------------------------


class TestPausedMemoryRegistry:
    def test_same_specs_as_when_active(self) -> None:
        """El modelo ve las mismas tools: el prefijo cacheado del prompt no cambia."""
        active = memory_registry(FakeSemanticStore())  # type: ignore[arg-type]
        paused = memory_registry(FakeSemanticStore(), paused=True)  # type: ignore[arg-type]

        assert paused.specs_for(["memory"]) == active.specs_for(["memory"])

    async def test_add_answers_paused_without_acking(self) -> None:
        registry = memory_registry(FakeSemanticStore(), paused=True)  # type: ignore[arg-type]

        result = await registry.execute("memory.add", {"content": "le gusta el mate"})

        assert result["error"]["code"] == MEMORY_PAUSED_CODE  # type: ignore[index]
        assert "pausa" in result["error"]["message"]  # type: ignore[index]
        # Ni un rastro de lo que se quiso guardar (regla #4).
        assert "mate" not in str(result)

    async def test_update_answers_paused_without_touching_the_store(self) -> None:
        store = FakeSemanticStore(update_result=_make_out("nuevo"))
        registry = memory_registry(store, paused=True)  # type: ignore[arg-type]

        result = await registry.execute(
            "memory.update", {"id": str(uuid4()), "content": "nuevo", "confirmed": True}
        )

        assert result["error"]["code"] == MEMORY_PAUSED_CODE  # type: ignore[index]
        assert store.update_calls == []

    async def test_search_and_delete_keep_working(self) -> None:
        """Leer (como el bloque de memoria) y olvidar siguen andando en pausa."""
        store = FakeSemanticStore(search_results=[_make_out("dato")], delete_result=True)
        registry = memory_registry(store, paused=True)  # type: ignore[arg-type]

        found = await registry.execute("memory.search", {"query": "dato"})
        await registry.execute("memory.delete", {"id": str(uuid4()), "confirmed": True})

        assert "error" not in found
        assert len(store.search_calls) == 1
        assert len(store.delete_calls) == 1

    async def test_not_paused_by_default(self) -> None:
        registry = memory_registry(FakeSemanticStore())  # type: ignore[arg-type]

        result = await registry.execute("memory.add", {"content": "le gusta el mate"})

        assert result["status"] == "ok"
