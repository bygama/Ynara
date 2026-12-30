import { z } from "zod";

import { AgendaEventSchema } from "./agenda";
import { MemoryExportSchema } from "./memory";
import { ModeSchema } from "./modes";
import { TaskSchema } from "./today";
import { UserOutSchema } from "./user";

/**
 * Export completo de la cuenta — mirror de `GET /v1/users/me/export`.
 *
 * Fuente de verdad: `apps/backend/app/schemas/account_export.py` (`AccountExport`)
 * + `apps/backend/docs/ENDPOINTS.md`. "Pydantic gana, Zod sigue": si el backend
 * cambia el envelope, se corrige este mirror en el mismo PR.
 *
 * Se espeja el envelope entero, bloque por bloque, reusando los mirrors que ya
 * existen (`MemoryExportSchema`, `AgendaEventSchema`, `TaskSchema`). Lo nuevo es
 * solo lo que no tenía Zod: sesiones, turnos, recordatorios y dispositivos.
 *
 * Ojo: este schema es una **compuerta**, no lo que se guarda. `z.object` descarta
 * las claves que no declara y `UserOutSchema` rellena defaults, así que el archivo
 * que baja la persona se arma con el JSON crudo que mandó el backend (ver
 * `useAccountExport` en `@ynara/core`). Validamos para no ofrecer como "tus datos"
 * algo que no es un export (un HTML de error, un body cortado), no para reescribirlo.
 */

/** Mirror de `TurnRole` (`app/enums.py`). */
export const TurnRoleSchema = z.enum(["user", "model"]);
export type TurnRole = z.infer<typeof TurnRoleSchema>;

/** Mirror de `DevicePlatform` (`app/enums.py`). */
export const DevicePlatformSchema = z.enum(["ios", "android", "web"]);
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

/**
 * Mirror de `ReminderStatus` (`app/enums.py`). `done`: la persona lo cerró desde la
 * pantalla (`PATCH /v1/reminders/{id}` con `status: "done"`; deshacer es `pending`).
 */
export const ReminderStatusSchema = z.enum(["pending", "sent", "cancelled", "done"]);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

/**
 * Mirror de `ReminderOut` (`app/schemas/reminder.py`): `text` de 1 a 1000 caracteres.
 * Los cuenta por code point, como Pydantic y Postgres: `.max()` de Zod cuenta
 * unidades UTF-16 (un emoji vale 2) y rechazaría un texto válido del backend.
 */
export const ReminderOutSchema = z.object({
  id: z.string().uuid(),
  text: z
    .string()
    .min(1)
    .refine((text) => [...text].length <= 1000, { message: "Máximo 1000 caracteres" }),
  remind_at: z.string().datetime({ offset: true }),
  status: ReminderStatusSchema,
  /** La regla (`RRULE:FREQ=DAILY`) si se repite: `remind_at` es la próxima fecha. */
  recurrence: z.string().nullable().optional(),
  /** En la fila de un día ya avisado o hecho, la serie de la que salió. */
  series_id: z.string().uuid().nullable().optional(),
});
export type ReminderOut = z.infer<typeof ReminderOutSchema>;

/**
 * Respuesta de `GET /v1/reminders` — mirror de `RemindersResponse`
 * (`app/schemas/reminder_api.py`): la página de `items` (por `remind_at` ascendente)
 * y el `total` del usuario, para paginar. `total` es un `int` pelado en Pydantic:
 * acá también (sin `nonnegative`).
 */
export const RemindersResponseSchema = z.object({
  items: z.array(ReminderOutSchema),
  total: z.number().int(),
});
export type RemindersResponse = z.infer<typeof RemindersResponseSchema>;

/**
 * Body de `POST /v1/reminders` — mirror de `ReminderCreate` (`extra=forbid`): arranca
 * `pending`. Con `recurrence`, `remind_at` da la hora y la primera fecha; si ya pasó o no cae
 * en la regla, el servidor la corre a la próxima. Responde el `ReminderOut` (201).
 */
export const ReminderCreateSchema = z
  .object({
    text: z
      .string()
      .min(1)
      .refine((text) => [...text].length <= 1000, { message: "Máximo 1000 caracteres" })
      .refine((text) => !text.includes("\0"), {
        message: "Hay un carácter que no se puede guardar",
      }),
    remind_at: z.string().datetime({ offset: true }),
    /** Una RRULE diaria, semanal, mensual o anual; `null` o ausente, una sola vez. */
    recurrence: z.string().min(1).max(200).nullable().optional(),
  })
  .strict();
export type ReminderCreate = z.infer<typeof ReminderCreateSchema>;

/**
 * Body de `PATCH /v1/reminders/{id}` — mirror de `ReminderPatch` (`extra=forbid`).
 * Parcial. `status` acepta `pending` (re-activar o deshacer), `cancelled` o `done`
 * (cerrarlo desde la pantalla); `sent` es solo del scheduler (422). Responde el
 * `ReminderOut`.
 */
export const ReminderPatchSchema = z
  .object({
    text: z
      .string()
      .min(1)
      .refine((text) => [...text].length <= 1000, { message: "Máximo 1000 caracteres" })
      .optional(),
    remind_at: z.string().datetime({ offset: true }).optional(),
    status: z.enum(["pending", "cancelled", "done"]).optional(),
    /** Una RRULE diaria, semanal, mensual o anual; `null` deja de repetirlo. */
    recurrence: z.string().min(1).max(200).nullable().optional(),
    /** Con `done` sobre uno que se repite: el día que se cierra, la hora que se ve. */
    occurrence_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type ReminderPatch = z.infer<typeof ReminderPatchSchema>;

/**
 * Body de `POST /v1/reminders/{id}/postpone` — mirror de `ReminderPostpone`. De uno que se
 * repite mueve solo el día `occurrence_at`, la hora que se ve; con una hora que ya pasó, lo deja sin volver a avisar.
 */
export const ReminderPostponeSchema = z
  .object({
    remind_at: z.string().datetime({ offset: true }),
    occurrence_at: z.string().datetime({ offset: true }),
  })
  .strict();
export type ReminderPostpone = z.infer<typeof ReminderPostponeSchema>;

/** Mirror de `AccountSessionExport`: solo el ciclo de vida de la sesión, sin contenido. */
export const AccountSessionExportSchema = z.object({
  id: z.string().uuid(),
  mode: ModeSchema,
  started_at: z.string().datetime({ offset: true }),
  ended_at: z.string().datetime({ offset: true }).nullable(),
});
export type AccountSessionExport = z.infer<typeof AccountSessionExportSchema>;

/** Mirror de `AccountTurnExport`: un turno crudo todavía no purgado, ya descifrado. */
export const AccountTurnExportSchema = z.object({
  id: z.string().uuid(),
  session_id: z.string().uuid(),
  role: TurnRoleSchema,
  content: z.string(),
  seq: z.number().int(),
  created_at: z.string().datetime({ offset: true }),
});
export type AccountTurnExport = z.infer<typeof AccountTurnExportSchema>;

/** Mirror de `AccountDeviceExport`: sin el `token` de push (el backend no lo manda). */
export const AccountDeviceExportSchema = z.object({
  id: z.string().uuid(),
  platform: DevicePlatformSchema,
  last_seen_at: z.string().datetime({ offset: true }),
});
export type AccountDeviceExport = z.infer<typeof AccountDeviceExportSchema>;

/**
 * Mirror de `AccountGoogleCalendarExport` (ADR-041 D6): el estado de la conexión con Google
 * Calendar, sin el refresh token (que nunca sale del backend).
 */
export const AccountGoogleCalendarExportSchema = z.object({
  status: z.enum(["connected", "revoked", "error"]),
  last_synced_at: z.string().datetime({ offset: true }).nullable(),
  connected_at: z.string().datetime({ offset: true }),
});
export type AccountGoogleCalendarExport = z.infer<typeof AccountGoogleCalendarExportSchema>;

/**
 * El `profile` del export es el `UserOut` de Pydantic, que es más laxo que
 * `UserOutSchema` en dos campos: `email` puede ser `null` (`EmailStr | None`, una
 * cuenta efímera no tiene) y `preferences` es un `dict` libre. Acá se aflojan esos
 * dos para que el export de una cuenta así no se rechace; `UserOutSchema` no se
 * toca porque lo usan `/v1/auth/me` y el onboarding.
 */
export const AccountProfileExportSchema = UserOutSchema.extend({
  email: z.string().nullable(),
  preferences: z.record(z.unknown()),
});
export type AccountProfileExport = z.infer<typeof AccountProfileExportSchema>;

/**
 * Envelope versionado de `GET /v1/users/me/export`. `version` es el formato de
 * este envelope, independiente del `memory.version`. Todas las listas vienen
 * completas, sin paginar. `version: 1` literal, igual que `MemoryExportSchema`: un
 * formato nuevo trae campos nuevos y tiene que pasar por este mirror.
 */
export const AccountExportSchema = z.object({
  version: z.literal(1),
  exported_at: z.string().datetime({ offset: true }),
  profile: AccountProfileExportSchema,
  memory: MemoryExportSchema,
  sessions: z.array(AccountSessionExportSchema),
  turns: z.array(AccountTurnExportSchema),
  events: z.array(AgendaEventSchema),
  tasks: z.array(TaskSchema),
  reminders: z.array(ReminderOutSchema),
  devices: z.array(AccountDeviceExportSchema),
  /** `null` si nunca conectó Google Calendar (ADR-041). Opcional para exports de antes. */
  google_calendar: AccountGoogleCalendarExportSchema.nullable().optional(),
});
export type AccountExport = z.infer<typeof AccountExportSchema>;
