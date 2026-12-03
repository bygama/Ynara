import { z } from "zod";

/*
 * Shapes provisionales del contrato de auth.
 *
 * SHAPE PROVISIONAL — pendiente de acuerdo con backend (ver issue
 * bygama/Ynara#6). Cuando @bygama cierre el contrato y aparezcan
 * los Pydantic en apps/backend/app/schemas/, mirrorear acá en el mismo
 * PR de Pydantic (regla AI-GUIDELINES "Pydantic gana, Zod sigue").
 */

// ============================================================
// Request shapes
// ============================================================

/**
 * Contraseña del alta: mirror de `PASSWORD_MIN_LENGTH` (10),
 * `PASSWORD_MAX_LENGTH` (128) y de la regla de letras y números del backend. Lo que el backend
 * chequea además (contraseñas comunes, el mail adentro) vuelve como 422. Bordes conocidos: Zod
 * cuenta unidades UTF-16 (un emoji vale 2) y `\d` es solo 0-9, mientras Python cuenta caracteres
 * y `isdigit()` acepta otros dígitos Unicode.
 */
const PasswordSchema = z
  .string()
  .min(10, "La contraseña tiene que tener al menos 10 caracteres")
  .max(128, "La contraseña es demasiado larga")
  .regex(/\p{L}/u, "La contraseña tiene que tener letras y números")
  .regex(/\d/, "La contraseña tiene que tener letras y números");

export const SignupRequestSchema = z.object({
  email: z.string().email("Email inválido"),
  password: PasswordSchema,
  /**
   * Código de invitación del registro. Opcional acá: lo exige el backend solo si corre
   * con `AUTH_INVITE_REQUIRED` (apagado por default), y si falta responde
   * 403 `invite_required`. Mismo tope que `RegisterRequest.invite_code` (32).
   */
  inviteCode: z.string().trim().max(32, "El código de invitación es demasiado largo").optional(),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email("Email inválido"),
  password: z.string().min(1, "Ingresá tu contraseña"),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

// ============================================================
// Response shapes
// ============================================================

export const AuthResponseSchema = z.object({
  token: z.string().min(1),
  userId: z.string().min(1),
  /** ISO 8601 con offset opcional. Opcional hasta acuerdo final con backend. */
  expiresAt: z.string().datetime({ offset: true }).optional(),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

// ============================================================
// Error shape (uniforme para 4xx)
// ============================================================

export const ApiErrorBodySchema = z.object({
  error: z.string(),
  detail: z.string(),
  /** Campo del form al que aplica, si corresponde (form binding). */
  field: z.string().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;
