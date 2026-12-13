import { z } from "zod";

/**
 * Contrato de la integración con Google Calendar de solo lectura (ADR-041 D7).
 * Espejo manual de los schemas Pydantic del backend ("Pydantic gana, Zod sigue").
 */

/** Estado de la conexión: `revoked` pide reconectar; `error` es una falla de la última sincronización. */
export const GoogleCalendarLinkStatusSchema = z.enum(["connected", "revoked", "error"]);
export type GoogleCalendarLinkStatus = z.infer<typeof GoogleCalendarLinkStatusSchema>;

/**
 * Respuesta de `GET /v1/integrations/google-calendar`, de `POST` (conectar) y de
 * `POST .../sync`. `available` es `true` solo si el backend tiene las credenciales de Google.
 * `status` es `null` si la persona nunca conectó.
 */
export const GoogleCalendarStateSchema = z.object({
  available: z.boolean(),
  connected: z.boolean(),
  status: GoogleCalendarLinkStatusSchema.nullable(),
  last_synced_at: z.string().datetime({ offset: true }).nullable(),
  imported_count: z.number().int().nonnegative(),
});
export type GoogleCalendarState = z.infer<typeof GoogleCalendarStateSchema>;

/** Body de `POST /v1/integrations/google-calendar`: el código de un solo uso de Google. */
export const GoogleCalendarConnectRequestSchema = z.object({
  code: z.string().min(1).max(2048),
});
export type GoogleCalendarConnectRequest = z.infer<typeof GoogleCalendarConnectRequestSchema>;
