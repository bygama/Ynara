import { z } from "zod";

/*
 * Schemas de auth contra el backend REAL (mirror de los Pydantic de
 * apps/backend/app/schemas, rutas /v1/auth/*). El user que devuelven
 * `register`/`GET /v1/auth/me` usa la fuente canónica `UserOutSchema`
 * (@ynara/shared-schemas); acá solo vive el shape del token, propio de auth.
 *
 * Contrato real:
 * - POST /v1/auth/register {email, password, display_name?} -> UserOut (SIN token)
 * - POST /v1/auth/token    {email, password}               -> access/refresh
 * - POST /v1/auth/google   {credential}                    -> access/refresh + account_linked
 * - GET  /v1/auth/me                                        -> UserOut
 */

/** Respuesta de `POST /v1/auth/token`. */
export const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string(),
  refresh_token: z.string().min(1),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

/**
 * Respuesta de `POST /v1/auth/google` (ADR-032 D1): los tokens del login más
 * `account_linked`, que viene en `true` cuando este ingreso unió con Google una cuenta que
 * entraba con contraseña (la contraseña dejó de valer). Mirror de `GoogleTokenOut`.
 */
export const GoogleTokenResponseSchema = TokenResponseSchema.extend({
  account_linked: z.boolean().default(false),
});
export type GoogleTokenResponse = z.infer<typeof GoogleTokenResponseSchema>;
