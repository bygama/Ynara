---
name: add-new-mode
description: Agrega un modo nuevo de Ynara (hoy son productividad, estudio, bienestar, vida y memoria), de punta a punta en backend, web y mobile. Usar cuando se pide un modo nuevo o cambiar el alias, las capas de memoria o las tools de un modo.
---

# Agregar un modo

Un modo es una entrada en `ynara.config.json` más su valor en el enum y su prompt. El router no
tiene lógica por modo: lee la config (`load_llm_config()`). Cómo se elige el modo de cada mensaje
lo decide ADR-030; leelo antes de sumar uno. Un modo nuevo cambia el producto: va con ADR (`adr-create`).

1. **Config:** entrada en `modes` de `ynara.config.json` con `model` (`agente` o `conversacional`),
   `memory_layers`, `tools_enabled` y `tone`. Pide confirmación humana (regla #1). `load_llm_config()` aborta el arranque si un modo `conversacional` tiene tools.
2. **Enum:** valor nuevo en `Mode` (`apps/backend/app/enums.py`). Es el `mode_enum` de Postgres,
   así que lleva migración Alembic (confirmación humana, regla #1).
3. **Prompt:** archivo del modo y su entrada en `_MODE_PROMPTS` (`app/llm/prompts/loader.py`). Los
   fragmentos compartidos (`IDENTITY_FRAGMENT`, `VOICE_FRAGMENT`) se suman solos.
   `tests/llm/test_prompts.py` tiene que seguir verde.
4. **Si usa `agente`:** sumarlo a `AGENT_MODES` (`packages/core/src/features/chat/constants.ts`).
5. **Front:** el tipo `Mode` en `packages/shared-schemas/src/modes.ts` y cada mapa por modo:
   `apps/web/src/components/ui/modes.ts`, `apps/web/src/features/chat/constants.ts`,
   `apps/mobile/src/components/ui/modes.ts`, `apps/mobile/src/lib/tokens.ts`,
   `packages/core/src/features/field/climate.ts` y `model.ts`, y el enum `ModeId` de
   `apps/admin/src/features/_shared/schemas.ts`. Color según `DESIGN.md`. Buscá el resto con
   `grep -rn "bienestar" apps packages --include=*.ts --include=*.tsx --include=*.py`.
6. **Docs:** `docs/product/MODES.md` (también el conteo del título) y el tono en
   `docs/product/TONE-OF-VOICE.md`.

Verificar: tests de backend del router y prompts, `pnpm turbo run typecheck` y
`apps/web/src/features/chat/constants.test.ts`.
