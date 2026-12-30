import { z } from "zod";

import { ModeSchema } from "./modes";

/**
 * Contrato del dashboard **Hoy** (build-plan Fase E): prioridades del día,
 * sugerencias proactivas y recap del día.
 *
 * Estado actual de los endpoints:
 *  - `/v1/tasks` → **operativo** (backend real, Tanda 1).
 *  - `/v1/suggestions` → **operativo** (v1 DERIVADA de las tareas del usuario, sin
 *    LLM; la generación con voz propia por LLM es roadmap F).
 *  - `/v1/recap` → **operativo** (v1 DERIVADA de lo que se completó hoy y los eventos de
 *    hoy, sin LLM; voz propia por LLM roadmap F).
 *
 * Snake_case y `datetime({ offset: true })` para espejar la convención Pydantic
 * del resto del backend (FastAPI), de modo que al cablear el endpoint real el
 * shape ya coincida ("Pydantic gana, Zod sigue").
 */

// ---------- Prioridades del día (`GET /v1/tasks`) ----------

/** Estado de una tarea: pendiente o hecha (el check del wireframe 06). */
export const TaskStatusSchema = z.enum(["pending", "done"]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** Prioridad de una tarea: `alta` es «lo importante» de Hoy. Mirror de `TaskPriority`. */
export const TaskPrioritySchema = z.enum(["normal", "alta"]);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

/**
 * Una prioridad del día. `scheduled_at` + `duration_min` arman la meta
 * "14:00 · 45 min"; cuando `status` es `done` la meta muestra "completada"
 * (derivado, no un campo aparte). El futuro modelo `Task` del backend sumará
 * campos de auditoría (created_at/updated_at) que no necesitamos en cliente.
 *
 * `mode` (tinte por modo, `null` = transversal) y `priority` los manda siempre el
 * backend. Van opcionales para no romper respuestas, mocks ni fixtures anteriores (web y
 * mobile tipan tareas a mano): una tarea sin `priority` se lee como `normal` y sin
 * `mode`, como transversal.
 */
export const TaskSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  status: TaskStatusSchema,
  /** Hora agendada (ISO con offset). `null` si la tarea no tiene horario. */
  scheduled_at: z.string().datetime({ offset: true }).nullable(),
  /** Duración estimada en minutos. `null` si no aplica. */
  duration_min: z.number().int().positive().nullable(),
  /** Modo que tinta la tarea. `null` (o ausente) si es transversal. */
  mode: ModeSchema.nullable().optional(),
  /** `alta` = «lo importante» del día; ausente = `normal`. */
  priority: TaskPrioritySchema.optional(),
  /** Cuándo se completó. `null` (o ausente) si está pendiente o si no se sabe (una vieja). */
  completed_at: z.string().datetime({ offset: true }).nullable().optional(),
  /** El lugar que le dio la persona al reordenar, desde 0. `null` si nunca se movió. */
  position: z.number().int().nullable().optional(),
});
export type Task = z.infer<typeof TaskSchema>;

/**
 * Título de lo que se manda al crear o editar un pendiente: de 1 a 200 caracteres,
 * contados por code point como Pydantic (`.max()` de Zod cuenta unidades UTF-16 y un
 * emoji valdría 2). El tope es de entrada: `TaskSchema` lee títulos más largos.
 */
const TaskTitleInSchema = z
  .string()
  .min(1)
  .refine((title) => [...title].length <= 200, { message: "Máximo 200 caracteres" })
  .refine((title) => !title.includes("\0"), { message: "Hay un carácter que no se puede guardar" });

/** Duración de lo que se manda: entero positivo, hasta 30 días (43200 minutos). */
const TaskDurationInSchema = z.number().int().positive().max(43200);

/**
 * Body de `POST /v1/tasks` («Sumar un pendiente»). Mirror de `TaskCreate`
 * (`extra=forbid`): `status` no se manda (arranca `pending`) y `priority`, si no
 * viene, es `normal`. Responde 201 con el `Task` (sin la clave `created`).
 */
export const TaskCreateSchema = z
  .object({
    title: TaskTitleInSchema,
    scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
    duration_min: TaskDurationInSchema.nullable().optional(),
    mode: ModeSchema.nullable().optional(),
    priority: TaskPrioritySchema.optional(),
  })
  .strict();
export type TaskCreate = z.infer<typeof TaskCreateSchema>;

/** Respuesta de `GET /v1/tasks`: las prioridades del día + el total. */
export const TasksResponseSchema = z.object({
  items: z.array(TaskSchema),
  total: z.number().int().nonnegative(),
});
export type TasksResponse = z.infer<typeof TasksResponseSchema>;

/**
 * Body de `PATCH /v1/tasks/{id}`: por ahora sólo togglea el estado (marcar
 * hecha / re-abrir desde el check). Mirror de la rama mínima del futuro
 * `TaskUpdate`.
 */
export const TaskPatchSchema = z.object({
  status: TaskStatusSchema,
});
export type TaskPatch = z.infer<typeof TaskPatchSchema>;

/**
 * Body PARCIAL de `PATCH /v1/tasks/{id}` (hoja del pendiente: corregir, pasar a
 * mañana, retintar, marcar importante). Mirror de `TaskPatch` de Pydantic
 * (`extra=forbid`): cualquier subconjunto, al menos un campo. `scheduled_at` y
 * `mode` se limpian con `null`; `status`, `title` y `priority` no aceptan `null`.
 * `TaskPatchSchema` (solo `status`) sigue siendo el toggle del check.
 *
 * Ojo con los nombres: este es el espejo de `TaskPatch` de Pydantic
 * (`app/schemas/task.py`). `TaskPatchSchema` quedó con ese nombre porque ya lo usan web
 * y mobile para el toggle, y es el caso `{ status }` de este mismo body.
 */
export const TaskUpdateSchema = z
  .object({
    status: TaskStatusSchema.optional(),
    title: TaskTitleInSchema.optional(),
    scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
    mode: ModeSchema.nullable().optional(),
    priority: TaskPrioritySchema.optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "El cambio no trae ningún campo",
  });
export type TaskUpdate = z.infer<typeof TaskUpdateSchema>;

/**
 * Body de `POST /v1/tasks/reorder` (el orden a mano de los pendientes; responde 204). Mirror
 * de `TaskReorder`: ids propios, sin repetir y hasta 200. Puede ser una parte de la lista: se
 * reparten los lugares que ya ocupaban y el resto no se mueve.
 */
export const TaskReorderSchema = z
  .object({ ids: z.array(z.string().uuid()).min(1).max(200) })
  .strict()
  .refine(({ ids }) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
    message: "No puede haber tareas repetidas",
  });
export type TaskReorder = z.infer<typeof TaskReorderSchema>;

// ---------- Sugerencias (`GET /v1/suggestions`) ----------

/**
 * Una sugerencia proactiva ("Ynara sugiere"): un título y su **porqué** (lo que
 * la hace honesta, no una orden arbitraria). `mode` la tinta y la asocia a un
 * modo; `null` si es transversal. Las genera el LLM real a futuro — hoy son
 * fixtures.
 */
export const SuggestionSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  /** El "porqué" de la sugerencia (subtítulo del wireframe 06/07). */
  why: z.string().min(1),
  /** Modo al que pertenece (para el tint), o `null` si es transversal. */
  mode: ModeSchema.nullable(),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

/** Respuesta de `GET /v1/suggestions`. */
export const SuggestionsResponseSchema = z.object({
  items: z.array(SuggestionSchema),
});
export type SuggestionsResponse = z.infer<typeof SuggestionsResponseSchema>;

// ---------- Recap del día (`GET /v1/recap`) ----------

/**
 * Recap del día (wireframe 15, CTA "Recap pendiente" del 06). `pending` mientras
 * no se cerró el día; al cerrarlo Ynara devuelve un `headline` editorial y los
 * `highlights` (lo que pasó). Generado por LLM a futuro; mock por ahora.
 */
export const RecapSchema = z.object({
  /** `true` mientras el día no se cerró (muestra el CTA en Hoy). */
  pending: z.boolean(),
  /** Fecha del día al que pertenece el recap (ISO con offset). */
  date: z.string().datetime({ offset: true }),
  /** Frase editorial de cierre (presente sólo si ya se generó). */
  headline: z.string().nullable(),
  /** Lo más importante del día, en bullets. Vacío si todavía está `pending`. */
  highlights: z.array(z.string()),
});
export type Recap = z.infer<typeof RecapSchema>;
