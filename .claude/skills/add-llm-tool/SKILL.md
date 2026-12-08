---
name: add-llm-tool
description: Agrega una tool que el alias `agente` puede llamar en el chat (calendar, task, reminder, memory u otro namespace). Usar cuando un modo necesita ejecutar una acción nueva desde el chat.
---

# Agregar una tool al alias `agente`

Solo `agente` llama tools (ADR-022, ADR-028; el modo por mensaje es de ADR-030). Una tool es una
capa fina sobre un service: la lógica vive en `apps/backend/app/services/`.

1. **Service primero.** Si la acción no existe en `app/services/`, va ahí, con sus tests.
2. **Tool** en `app/llm/tools/<namespace>.py` (un archivo por namespace): el schema Pydantic de
   argumentos y la clase que implementa el Protocol `Tool` de `tools/base.py`. Usá `IsoDatetime`
   para fechas (validadas con `context=tz_context(self._tz)`, así una fecha sin offset es hora
   local del usuario) y `tool_error` para errores. Copiá la forma de `AgentCreateEventTool`
   (`tools/calendar.py`).
3. **Registro.**
   - Namespace existente: sumá la tool a `<namespace>_registry(store)` en el mismo
     `tools/<namespace>.py` (ej. `calendar_registry` en `tools/calendar.py`).
   - Namespace nuevo: en `tools/<namespace>.py`, un `<Namespace>Store(session, user_id)` y
     `<namespace>_registry(store, *, tz)`; en `tools/agent_registry.py`, el wrapper
     `_<namespace>_registry(session, user_id, tz)` y su entrada en `_AGENT_TOOL_BUILDERS`.
   - Si la tool necesita algo más que `session`, `user_id` y `tz`, mirá cómo entra `memory`
     (`MemoryContext` / `memory_registry`), que no pasa por ese mapa.
4. **Habilitarla por modo** en `tools_enabled` de `ynara.config.json` (cambiarlo pide confirmación
   humana, regla #1).
5. **Tests:** `tests/llm/test_<namespace>_tool.py` (copiá `test_calendar_tool.py`). Los nombres con
   punto se mapean a `__` para la API: `tests/llm/test_provider_tool_names.py` tiene que seguir
   verde.
6. **Catálogo:** la tool nueva va en `apps/backend/docs/TOOLS.md` en el mismo PR.

Nunca: escribir memoria de forma sincrónica desde la tool (va por Celery), ni loguear argumentos
con contenido del usuario (regla #4a).
