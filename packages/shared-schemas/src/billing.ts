import { z } from "zod";

/*
 * Planes y suscripciones (ADR-043). Espejo manual de los schemas Pydantic del backend
 * («Pydantic gana, Zod sigue»). Premium es solo más uso: los topes diarios de chat y
 * de voz son más altos y las funciones son las mismas. El cobro va por Mercado Pago y
 * está apagado mientras `billing_enabled` sea `false`.
 */

/** El plan efectivo: `premium` si `premium_until` es a futuro; si no, `free`. */
export const PlanSchema = z.enum(["free", "premium"]);
export type Plan = z.infer<typeof PlanSchema>;

/** Estado de una suscripción de Mercado Pago (`preapproval`). */
export const SubscriptionStatusSchema = z.enum(["pending", "authorized", "paused", "cancelled"]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

const Timestamp = z.string().datetime({ offset: true });

/**
 * La suscripción más reciente que no está `pending` (o la `pending`, si es la única).
 * `cancelled` dice si la persona se dio de baja: el período pagado sigue igual.
 */
export const BillingSubscriptionSchema = z.object({
  status: SubscriptionStatusSchema,
  next_payment_date: Timestamp.nullable(),
  cancelled: z.boolean(),
});
export type BillingSubscription = z.infer<typeof BillingSubscriptionSchema>;

/**
 * El uso de hoy, en porcentaje del tope y redondeado hacia abajo: 100 es que se llegó.
 * `chat_percent` es el mayor entre tokens y costo (nunca USD ni tokens crudos) y
 * `voice_percent`, el mayor entre lo dictado y lo que Ynara leyó en voz alta. Los minutos
 * son solo los dictados: los usados, hacia arriba, y el tope, hacia abajo.
 */
export const BillingUsageSchema = z.object({
  chat_percent: z.number().int().min(0).max(100),
  voice_percent: z.number().int().min(0).max(100),
  voice_minutes_used: z.number().int().nonnegative(),
  voice_minutes_limit: z.number().int().nonnegative(),
});
export type BillingUsage = z.infer<typeof BillingUsageSchema>;

/**
 * Lo que trae Premium por día, para decirlo antes de pagar: cuántas veces el chat del
 * plan gratuito y el tope de voz en minutos. Siempre viene, sea cual sea el plan.
 */
export const PremiumUsageSchema = z.object({
  chat_multiplier: z.number().int().positive(),
  voice_minutes_limit: z.number().int().nonnegative(),
});
export type PremiumUsage = z.infer<typeof PremiumUsageSchema>;

/** Respuesta de `GET /v1/billing/me` y de `POST /v1/billing/sync`. */
export const BillingMeSchema = z.object({
  plan: PlanSchema,
  premium_until: Timestamp.nullable(),
  billing_enabled: z.boolean(),
  price_ars: z.number().int().positive(),
  subscription: BillingSubscriptionSchema.nullable(),
  usage: BillingUsageSchema,
  premium_usage: PremiumUsageSchema,
});
export type BillingMe = z.infer<typeof BillingMeSchema>;

/**
 * Body de `POST /v1/billing/checkout`. Sin `payer_email`, el backend usa el mail de la
 * cuenta; tiene que ser el de la cuenta de Mercado Pago con la que se paga.
 */
export const CheckoutInSchema = z.object({
  payer_email: z.string().trim().email("Revisá el mail.").max(254).optional(),
});
export type CheckoutIn = z.infer<typeof CheckoutInSchema>;

/**
 * Respuesta de `POST /v1/billing/checkout` (`201`): adónde mandar a pagar. Quien
 * redirige revisa que sea https (los mocks vuelven a la misma app).
 */
export const CheckoutOutSchema = z.object({
  init_point: z.string().url(),
});
export type CheckoutOut = z.infer<typeof CheckoutOutSchema>;

/** Códigos de error de billing (`detail: {code, message}`). */
export const BILLING_ERROR_CODES = [
  "billing_disabled",
  "subscription_active",
  "checkout_in_progress",
  "no_active_subscription",
  "payer_email_required",
  "billing_provider_error",
  "billing_cancel_failed",
] as const;
export type BillingErrorCode = (typeof BILLING_ERROR_CODES)[number];

/**
 * Body de `PATCH /v1/admin/users/plan`: da Premium hasta una fecha, o lo quita con
 * `premium_until: null`.
 */
export const AdminPlanInSchema = z.object({
  email: z.string().trim().email("Revisá el mail."),
  premium_until: Timestamp.nullable(),
});
export type AdminPlanIn = z.infer<typeof AdminPlanInSchema>;

/** Respuesta de `PATCH /v1/admin/users/plan`: el plan que quedó. */
export const AdminPlanOutSchema = z.object({
  plan: PlanSchema,
  premium_until: Timestamp.nullable(),
});
export type AdminPlanOut = z.infer<typeof AdminPlanOutSchema>;
