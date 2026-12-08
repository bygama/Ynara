import { z } from "zod";

export const ModeSchema = z.enum(["productividad", "estudio", "bienestar", "vida", "memoria"]);
export type Mode = z.infer<typeof ModeSchema>;

export const MemoryLayerSchema = z.enum(["semantic", "episodic", "procedural"]);
export type MemoryLayer = z.infer<typeof MemoryLayerSchema>;

/**
 * Un modo del catálogo de `GET /v1/modes`. Mirror de `ModeOut`
 * (`apps/backend/app/api/v1/modes.py`): `model` es el alias del modo, nunca el
 * id de modelo del proveedor.
 */
export const ModeCatalogEntrySchema = z.object({
  id: ModeSchema,
  model: z.string(),
  memory_layers: z.array(z.string()),
  tools_enabled: z.array(z.string()),
  tone: z.string(),
});
export type ModeCatalogEntry = z.infer<typeof ModeCatalogEntrySchema>;

/**
 * Respuesta de `GET /v1/modes`. Mirror de `ModesResponse`.
 *
 * `auto_mode_enabled` dice si el backend clasifica los pedidos `mode: "auto"`
 * (ADR-035 D7, `MODE_CLASSIFIER_ENABLED`). El Pydantic lo manda siempre; acá es
 * opcional para leer igual la respuesta de un backend anterior.
 */
export const ModesResponseSchema = z.object({
  modes: z.array(ModeCatalogEntrySchema),
  auto_mode_enabled: z.boolean().optional(),
});
export type ModesResponse = z.infer<typeof ModesResponseSchema>;
