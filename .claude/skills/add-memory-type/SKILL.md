---
name: add-memory-type
description: Agrega una capa de memoria nueva junto a semantic, episodic y procedural. Es el cambio más pesado del repo, toca tablas sagradas y requiere ADR. Usar ante cualquier pedido de un tipo de memoria nuevo o de cambiar el esquema de una capa.
---

# Agregar una capa de memoria

Toca tablas sagradas (regla #3): tests pasando, **1 aprobación humana formal en el PR** y commit
propio para la migración. Sin ADR aceptado no se empieza.

1. **ADR** con `adr-create`, sobre ADR-010 (engine de memoria v2) y ADR-007 (cifrado por campo,
   decay y retención). Debe decir qué guarda la capa, quién la escribe y qué modos la leen.
2. **Modelo y migración:** modelo en `app/models/memory.py` con el cifrado por usuario de las otras
   capas, schema espejo en `app/schemas/memory.py` y migración Alembic. Si guarda vectores,
   `vector(1024)` (bge-m3, ADR-008).
3. **Wrapper** en `app/memory/`: copiá el de la capa más parecida. No hay una forma única: semantic
   y episodic tienen `add`/`search`, procedural usa `upsert`/`get`; todas tienen `list_all`, `count`,
   `delete` y `wipe`.
   Toda escritura queda en `audit_log` (`app/memory/audit.py`).
4. **Escritura:** siempre asíncrona por Celery; la consolidación aplica operaciones vía
   `app/llm/memory_engine.apply_ops` (`app/workflows/consolidation.py`). Retención o decay, en
   `app/workflows/`.
5. **Modos:** sumar la capa a `memory_layers` de los modos que la leen en `ynara.config.json`.
6. **Export y borrado de cuenta:** la capa entra en `MemoryService.export_all` y en `wipe_execute`
   (`app/services/memory.py`), que usan `GET /v1/users/me/export` y `DELETE /v1/users/me`.
7. **Docs:** `docs/product/MEMORY.md` y `apps/backend/docs/MODELS.md`.
