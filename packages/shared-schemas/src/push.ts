import { z } from "zod";

/*
 * Avisos por Web Push (VAPID). Espejo manual de los schemas Pydantic del backend
 * («Pydantic gana, Zod sigue»). El permiso del navegador y la suscripción son del
 * dispositivo; qué tipos de aviso llegan vive en `users.preferences` (`notify_*`).
 */

/**
 * Respuesta de `GET /v1/push/config`. `public_key` es la clave pública VAPID en
 * base64url sin relleno (el punto sin comprimir, 65 bytes), o `null` si el servidor
 * todavía no tiene claves: entonces no hay avisos.
 */
export const PushConfigSchema = z.object({
  public_key: z.string().min(1).nullable(),
});
export type PushConfig = z.infer<typeof PushConfigSchema>;

/** Postgres no guarda el carácter nulo: el backend lo rechaza con un 422. */
const hasNoNul = (text: string) => !text.includes("\0");

/**
 * Body de `POST /v1/push/subscriptions`: lo que devuelve `PushSubscription.toJSON()`.
 * El backend hace upsert por `endpoint` (https, 2048 caracteres como mucho: los de WNS pasan de 512). `toJSON()`
 * trae además `expirationTime`, que no se manda.
 */
export const PushSubscriptionInSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((url) => url.startsWith("https://"), "El endpoint tiene que ser https")
    .refine(hasNoNul),
  keys: z.object({
    p256dh: z.string().min(1).max(128).refine(hasNoNul),
    auth: z.string().min(1).max(64).refine(hasNoNul),
  }),
});
export type PushSubscriptionIn = z.infer<typeof PushSubscriptionInSchema>;

/** Body de `DELETE /v1/push/subscriptions`. Idempotente: `204` aunque no exista. */
export const PushSubscriptionDeleteSchema = z.object({
  endpoint: z.string().min(1).max(2048).refine(hasNoNul),
});
export type PushSubscriptionDelete = z.infer<typeof PushSubscriptionDeleteSchema>;

/** Respuesta de `POST /v1/push/test` (`202`): a cuántas suscripciones salió el aviso. */
export const PushTestOutSchema = z.object({
  sent: z.number().int().nonnegative(),
});
export type PushTestOut = z.infer<typeof PushTestOutSchema>;

/** Qué hace un botón del aviso de un recordatorio: «Hecho» o «En 10 minutos». */
export const PushActionSchema = z.enum(["done", "snooze"]);
export type PushAction = z.infer<typeof PushActionSchema>;

/**
 * Body de `POST /v1/push/actions` (`204`). Sin sesión: el token del aviso es la
 * autorización (`401`/`410` si no sirve, `404` si el recordatorio ya no está).
 */
export const PushActionInSchema = z.object({
  token: z.string().min(1).max(2048),
  action: PushActionSchema,
});
export type PushActionIn = z.infer<typeof PushActionInSchema>;
