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
 * Contraseña del alta y del cambio por código: mirror de `PASSWORD_MIN_LENGTH` (10),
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
  inviteCode: z
    .string()
    .trim()
    .max(32, "El código de invitación es demasiado largo")
    .refine((code) => !code.includes("\0"), { message: "Hay un carácter que no se puede guardar" })
    .optional(),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email("Email inválido"),
  password: z.string().min(1, "Ingresá tu contraseña"),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/**
 * Pedido del código para recuperar la contraseña (`POST /v1/auth/password/forgot`, ADR-034 D2).
 * El backend responde 202 haya o no una cuenta con ese mail.
 */
export const PasswordForgotRequestSchema = z.object({
  // El autocompletado del celular suele dejar un espacio al final.
  email: z.string().trim().email("Email inválido"),
});
export type PasswordForgotRequest = z.infer<typeof PasswordForgotRequestSchema>;

/**
 * Código del mail: 8 caracteres del alfabeto del backend (`RESET_CODE_ALPHABET`: sin 0, O, 1,
 * I ni L). Se aceptan minúsculas, espacios y guiones (el backend los normaliza); acá se frena
 * lo que no puede ser un código, para no gastar un pedido.
 */
const RESET_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/;

/**
 * Cambio de contraseña con el código (`POST /v1/auth/password/reset`, ADR-034 D4). Mirror de
 * `PasswordResetRequest`: `newPassword` viaja como `new_password` y tiene los topes del alta.
 */
export const PasswordResetRequestSchema = z.object({
  email: z.string().trim().email("Email inválido"),
  code: z
    .string()
    .trim()
    .min(1, "Ingresá el código del mail")
    .max(32, "El código tiene 8 caracteres, como ABCD-2345")
    .refine(
      (value) => RESET_CODE_PATTERN.test(value.replace(/[\s-]/g, "").toUpperCase()),
      "El código tiene 8 letras y números, sin 0, O, 1, I ni L, como ABCD-2345",
    ),
  newPassword: PasswordSchema,
});
export type PasswordResetRequest = z.infer<typeof PasswordResetRequestSchema>;

/**
 * Cambio de contraseña con la sesión iniciada (`POST /v1/auth/password/change`). Mirror de
 * `PasswordChangeRequest`: viajan como `current_password` y `new_password`. La actual no tiene
 * topes, como en el login. Que la nueva no incluya el mail lo dice el backend (422).
 */
export const PasswordChangeRequestSchema = z.object({
  currentPassword: z.string().min(1, "Ingresá tu contraseña actual"),
  newPassword: PasswordSchema,
});
export type PasswordChangeRequest = z.infer<typeof PasswordChangeRequestSchema>;

/**
 * Crear una contraseña en una cuenta que entra con Google (`POST /v1/auth/password/set`).
 * Mirror de `PasswordSetRequest`: `googleCredential` (viaja como `google_credential`) es un ID
 * token nuevo, pedido con el `nonce` de `POST /v1/auth/password/set/challenge`.
 */
export const PasswordSetRequestSchema = z.object({
  googleCredential: z.string().min(1).max(8192),
  newPassword: PasswordSchema,
});
export type PasswordSetRequest = z.infer<typeof PasswordSetRequestSchema>;

/**
 * Cerrar la sesión en los otros dispositivos (`POST /v1/auth/sessions/revoke-others`). Mirror de
 * `RevokeOtherSessionsRequest`: `refreshToken` (viaja como `refresh_token`) es el vigente de esta
 * sesión. Un access robado solo no alcanza.
 */
export const RevokeOtherSessionsRequestSchema = z.object({
  refreshToken: z.string().min(1).max(8192),
});
export type RevokeOtherSessionsRequest = z.infer<typeof RevokeOtherSessionsRequestSchema>;

// ============================================================
// Response shapes
// ============================================================

/**
 * Respuesta de `POST /v1/auth/password/set/challenge`. Mirror de `PasswordChallengeOut`: el
 * `nonce` que la web le pasa a Google. Vale 5 minutos y sirve una sola vez.
 */
export const PasswordChallengeOutSchema = z.object({
  nonce: z.string().min(1),
});
export type PasswordChallengeOut = z.infer<typeof PasswordChallengeOutSchema>;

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
