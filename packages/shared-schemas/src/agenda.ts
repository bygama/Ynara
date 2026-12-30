import { z } from "zod";

import { ModeSchema } from "./modes";

/**
 * Contrato del dominio **Agenda** (build-plan Fase F): el día/semana de bloques
 * horarios (wireframes 10/11).
 *
 * **PROVISIONAL — todavía no hay backend.** No existe el modelo `CalendarEvent`
 * ni `/v1/events`; el dominio se construye *mock-first* (como Hoy): estos schemas
 * son el contrato tipado contra el que corre el handler mock, y la fuente de
 * verdad cuando el backend exista. Track backend (FRONTEND-APP-BUILD-PLAN §4):
 * `CalendarEvent` model + CRUD `/v1/events` *(gate regla #1 + decisión modelo
 * propio, ya tomada)*.
 *
 * Snake_case y `datetime({ offset: true })` para espejar la convención Pydantic
 * del backend ("Pydantic gana, Zod sigue"): al cablear el endpoint real el shape
 * ya coincide. El **fin** del bloque es derivado (`start_at + duration_min`), no
 * un campo aparte: una sola fuente de verdad (igual que `Task`).
 *
 * El tipo se llama `AgendaEvent` (no `Event`) para no chocar con el `Event` del
 * DOM en TS.
 */

/** Estado de un evento. `tentative` = sin confirmar; `cancelled` = se muestra tachado. */
export const EventStatusSchema = z.enum(["confirmed", "tentative", "cancelled"]);
export type EventStatus = z.infer<typeof EventStatusSchema>;

/**
 * Origen de un evento (ADR-041). `google` = importado de Google Calendar: en Ynara es de solo
 * lectura (`PATCH`/`DELETE` responden 409 `event_read_only`).
 */
export const EventSourceSchema = z.enum(["ynara", "google"]);
export type EventSource = z.infer<typeof EventSourceSchema>;

/**
 * Invariante ADR-023: un evento con `recurrence` DEBE traer `time_zone`, si no
 * el recurrente se corre en los cambios de DST (la alternativa "solo UTC" quedó
 * descartada en el ADR). Se aplica al evento completo y al create, NO al patch
 * parcial (que puede tocar `recurrence` dejando el `time_zone` ya guardado).
 */
function recurrenceNeedsTimeZone(
  ev: { recurrence?: readonly string[] | null; time_zone?: string | null },
  ctx: z.RefinementCtx,
): void {
  if (ev.recurrence && ev.recurrence.length > 0 && !ev.time_zone) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["time_zone"],
      message: "time_zone es obligatorio en eventos con recurrence.",
    });
  }
}

/** Postgres no guarda el carácter nulo: el backend lo rechaza con un 422. */
const TextInSchema = z
  .string()
  .refine((text) => !text.includes("\0"), { message: "Hay un carácter que no se puede guardar" });

/** Notas de un evento: hasta 4000 caracteres, contados por code point como Pydantic. */
const EventNotesInSchema = TextInSchema.refine((notes) => [...notes].length <= 4000, {
  message: "Máximo 4000 caracteres",
});

/**
 * Las líneas de una serie: la web suma un `EXDATE` por cada fecha que se saltea. Hasta 400, de
 * 500 caracteres cada una y 25.000 entre todas. La regla en sí no se valida.
 */
const RecurrenceInSchema = z
  .array(TextInSchema.refine((line) => [...line].length <= 500, { message: "Línea muy larga" }))
  .max(400)
  .refine((lines) => lines.reduce((sum, line) => sum + [...line].length, 0) <= 25_000, {
    message: "Son demasiadas fechas para una sola serie",
  });

/** El puerto del enlace, si trae uno, está entre 1 y 65535. */
function hasValidPort(url: string): boolean {
  const port = /^[^/]*\/\/[^/?#]*:([^\]/?#]*)(?:[/?#]|$)/.exec(url)?.[1];
  return !port || (/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535);
}

/** Enlace de la reunión: solo `http` o `https`, porque la pantalla lo pone en un `href`. */
const MeetingUrlInSchema = z
  .string()
  .trim()
  .max(2048)
  .regex(/^https?:\/\/[^\s/?#\\:@][^\s\\]*$/i, "Pegá un enlace que empiece con https://")
  .refine((url) => !/^[^/]*\/\/[^/?#]*@/.test(url), {
    message: "El enlace no puede tener usuario ni contraseña",
  })
  .refine(hasValidPort, { message: "El puerto del enlace no es válido" });

/**
 * Un evento de la agenda. `start_at` + `duration_min` arman el bloque ("14:00 ·
 * 45 min"); el fin se deriva. `mode` lo tinta y lo asocia a un modo (`null` si es
 * transversal). `location` es la nota/lugar opcional (subtítulo del bloque).
 */
export const AgendaEventSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().min(1),
    /** Inicio del bloque (ISO con offset). */
    start_at: z.string().datetime({ offset: true }),
    /** Duración en minutos (> 0). El fin es `start_at + duration_min` (derivado). */
    duration_min: z.number().int().positive(),
    /** Modo al que pertenece (para el tint), o `null` si es transversal. */
    mode: ModeSchema.nullable(),
    /** Estado del evento. */
    status: EventStatusSchema,
    /** Nota o lugar opcional (subtítulo del bloque). `null` si no tiene. */
    location: z.string().nullable(),
    // ── Calendario v2 (ADR-023) — campos opcionales, back-compat con el mock ────
    /**
     * Huso IANA del wall-clock del evento (ej. `"America/Argentina/Buenos_Aires"`).
     * `null`/ausente = hora local del cliente. **Requerido** en eventos con
     * `recurrence` para que un recurrente no se corra en los cambios de DST.
     */
    time_zone: z.string().nullable().optional(),
    /** Día completo (fecha sin hora): `start_at` se interpreta como fecha. Ausente/`false` = evento con hora. */
    all_day: z.boolean().optional(),
    /**
     * Recurrencia: líneas RFC 5545 (`RRULE`/`RDATE`/`EXDATE`). `null`/ausente =
     * evento único. La expansión a instancias vive en `@ynara/core` (engine
     * `rrule-temporal`, pendiente de aprobación de dep — ADR-023).
     */
    recurrence: z.array(z.string()).nullable().optional(),
    /**
     * Origen del evento (ADR-041). El backend lo manda siempre; es opcional acá para no romper
     * los mocks ni los eventos armados a mano (ausente = `ynara`).
     */
    source: EventSourceSchema.optional(),
    /** Notas de la persona. Siempre `null` en un evento de Google (no se importan). */
    notes: z.string().nullable().optional(),
    /** Enlace de la reunión (`http`/`https`). Siempre `null` en un evento de Google. */
    meeting_url: z.string().nullable().optional(),
    // Una fecha movida no es un override (`recurrence_id`): la serie la saltea y queda un
    // evento suelto (`OccurrenceMoveSchema`).
  })
  .superRefine(recurrenceNeedsTimeZone);
export type AgendaEvent = z.infer<typeof AgendaEventSchema>;

/** Respuesta de `GET /v1/events`: los eventos (del día/rango pedido) + el total. */
export const EventsResponseSchema = z.object({
  items: z.array(AgendaEventSchema),
  total: z.number().int().nonnegative(),
});
export type EventsResponse = z.infer<typeof EventsResponseSchema>;

/**
 * Body de `POST /v1/events` (crear). Form mínimo: título + inicio + duración; el
 * `mode` y la `location` son opcionales (el server/mock completa `null` por
 * default), y el `status` arranca `confirmed`.
 */
export const EventCreateSchema = z
  .object({
    title: TextInSchema.pipe(z.string().min(1)),
    start_at: z.string().datetime({ offset: true }),
    duration_min: z.number().int().positive(),
    mode: ModeSchema.nullable().optional(),
    location: TextInSchema.nullable().optional(),
    time_zone: TextInSchema.nullable().optional(),
    all_day: z.boolean().optional(),
    recurrence: RecurrenceInSchema.nullable().optional(),
    notes: EventNotesInSchema.nullable().optional(),
    meeting_url: MeetingUrlInSchema.nullable().optional(),
  })
  .superRefine(recurrenceNeedsTimeZone);
export type EventCreate = z.infer<typeof EventCreateSchema>;

/**
 * Body de `PATCH /v1/events/{id}` (editar). Update parcial: cualquier campo
 * editable puede mandarse; los no enviados quedan intactos.
 */
export const EventPatchSchema = z.object({
  title: TextInSchema.pipe(z.string().min(1)).optional(),
  start_at: z.string().datetime({ offset: true }).optional(),
  duration_min: z.number().int().positive().optional(),
  mode: ModeSchema.nullable().optional(),
  status: EventStatusSchema.optional(),
  location: TextInSchema.nullable().optional(),
  time_zone: TextInSchema.nullable().optional(),
  all_day: z.boolean().optional(),
  recurrence: RecurrenceInSchema.nullable().optional(),
  notes: EventNotesInSchema.nullable().optional(),
  meeting_url: MeetingUrlInSchema.nullable().optional(),
});
export type EventPatch = z.infer<typeof EventPatchSchema>;

/**
 * Body de `POST /v1/events/{id}/occurrences/move`: mueve una sola fecha de una serie.
 * `occurrence_start` es su inicio, como lo da `expand`. Sin `duration_min` queda la de la serie.
 */
export const OccurrenceMoveSchema = z.object({
  occurrence_start: z.string().datetime({ offset: true }),
  start_at: z.string().datetime({ offset: true }),
  duration_min: z.number().int().positive().nullable().optional(),
});
export type OccurrenceMove = z.infer<typeof OccurrenceMoveSchema>;

/** La serie, con esa fecha salteada en su última línea, y el evento suelto que la reemplaza. */
export const OccurrenceMovedSchema = z.object({
  series: AgendaEventSchema,
  event: AgendaEventSchema,
});
export type OccurrenceMoved = z.infer<typeof OccurrenceMovedSchema>;
