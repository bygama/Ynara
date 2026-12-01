---
name: adr-create
description: Crea o enmienda un ADR en docs/architecture/adrs/. Usar antes de cambiar el stack, los modelos o proveedores, la memoria o la infra, y cuando una decisión aceptada cambia.
---

# Crear o enmendar un ADR

1. **Número:** el siguiente libre en `docs/architecture/adrs/` (`ls` y sumá uno). Archivo
   `ADR-NNN-slug-corto.md`.
2. **Forma:** copiá la estructura del ADR más reciente (`## Estado`, `## Fecha`, `## Contexto`,
   `## Decisión` con decisiones numeradas `D1…`, y consecuencias). Rioplatense, sin relleno.
3. **Estado:** `Propuesto` al abrir el PR; `Aceptado` cuando se aprueba.
4. **Índice:** sumá la fila en la tabla de `docs/architecture/README.md` en el mismo PR.
5. **Cambiar una decisión aceptada:**
   - Si la reemplaza entera, ADR nuevo; el viejo pasa a `Reemplazado por ADR-NNN`.
   - Si cambia una parte, ADR nuevo que la enmienda; el viejo suma arriba
     `Aceptado — enmendado por ADR-NNN (D2, …)` y una nota corta. El resto del ADR viejo no se
     reescribe.
   Actualizá el estado en el índice.
6. El PR de implementación va después del ADR aceptado.
