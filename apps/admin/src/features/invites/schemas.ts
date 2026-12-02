import { z } from "zod";

/**
 * Contrato de `/v1/admin/invite-codes` (registro por invitación): mirror de `InviteCodeOut` /
 * `InviteCodeList` / `InviteCodeCreate` de `apps/backend/app/schemas/invite_code.py`.
 *
 * El código sí viaja (el operador lo necesita para repartirlo); no es contenido de
 * usuario ni PII. El parse es el gate de siempre: un campo que no esté acá no llega al
 * render.
 */

export const InviteCodeStatus = z.enum(["active", "exhausted", "expired", "inactive"]);
export type InviteCodeStatusT = z.infer<typeof InviteCodeStatus>;

export const InviteCodeOut = z.object({
  id: z.string(),
  code: z.string(),
  max_uses: z.number().int(),
  uses: z.number().int(),
  remaining: z.number().int(),
  is_active: z.boolean(),
  expires_at: z.string().nullable(),
  created_at: z.string(),
  status: InviteCodeStatus,
});
export type InviteCodeOutT = z.infer<typeof InviteCodeOut>;

export const InviteCodeList = z.object({ items: z.array(InviteCodeOut) });
export type InviteCodeListT = z.infer<typeof InviteCodeList>;

/** Tope del cupo (`INVITE_MAX_USES_LIMIT` del backend). */
export const INVITE_MAX_USES_LIMIT = 10_000;

export const InviteCodeCreate = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{8,32}$/, "El código va de 8 a 32 letras, números o guiones.")
    .optional(),
  max_uses: z
    .number()
    .int()
    .min(1, "El cupo va de 1 a 10.000.")
    .max(INVITE_MAX_USES_LIMIT, "El cupo va de 1 a 10.000."),
  expires_at: z
    .string()
    .datetime({ offset: true })
    .refine(
      (value) => new Date(value).getTime() > Date.now(),
      "El vencimiento tiene que ser a futuro.",
    )
    .optional(),
});
export type InviteCodeCreateT = z.infer<typeof InviteCodeCreate>;
