import { type BillingMe, billingErrorCode, canCancel } from "@ynara/core/features/billing";
import { ApiError } from "@/lib/api";
import { shouldEnableMocks } from "@/lib/env";

/**
 * Textos de los planes (ADR-043). Premium es solo más uso: las mismas funciones que el
 * gratuito, con topes diarios de chat y voz más altos. Nunca se promete otra cosa.
 */

/** Con el cobro apagado: no hay otro lugar donde pagar. */
export const BILLING_OFF_TEXT = "Todavía no se puede pagar Premium.";

/** Adónde lleva el enlace a Premium (el tope del chat o de la voz): abre el paywall en Vos. */
export const PREMIUM_HREF = "/tu?plan=premium&desde=tope";

const PRICE = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});

/** `$8.500`, sin decimales y con el espacio del formato pegado al número. */
export function formatPrice(ars: number): string {
  return PRICE.format(ars).replace(/\s/g, "");
}

const DAY = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "numeric" });

/** `16/1`: el día, en la zona del dispositivo. */
export function formatDay(iso: string): string {
  return DAY.format(new Date(iso));
}

/** Espacio duro entre el número y su unidad. */
const NBSP = " ";

/** `30 min`: los minutos de voz por día. */
export function minutesText(minutes: number): string {
  return `${minutes}${NBSP}min`;
}

/** `37 %`: lo usado del tope de hoy. */
export function usageText(percent: number): string {
  return `${percent}${NBSP}%`;
}

/** Desde qué porcentaje un medidor avisa que queda poco. */
const LOW_FROM = 80;

/** Lo que dice un medidor cuando queda poco o se llegó al tope; antes, nada. */
export function usageNotice(percent: number): string | null {
  if (percent >= 100) return "Llegaste al tope de hoy.";
  return percent >= LOW_FROM ? "Te queda poco por hoy." : null;
}

/**
 * Cuándo vuelven a cero los dos: el backend corta el día del chat y el de la voz a la
 * medianoche de Buenos Aires (`APP_TIMEZONE`), esté donde esté la persona.
 */
export const USAGE_RENEWAL_TEXT = "Vuelve a cero a la medianoche, hora de Argentina.";

/** La bajada después de la baja (la fecha la dice solo la fila). */
export function cancelledText(premiumUntil: string): string {
  return `Te diste de baja. Seguís con Premium hasta el ${formatDay(premiumUntil)}.`;
}

/** La bajada de la fila del plan: una sola, la del estado de ahora. */
export function planSubText(me: BillingMe): string | undefined {
  const sub = me.subscription;
  if (me.plan === "free") {
    // Una pausada puede volver a cobrar: se dice, y se puede dar de baja.
    if (sub?.status === "paused" && !sub.cancelled) {
      return "Tenés una suscripción pausada en Mercado Pago.";
    }
    return sub?.status === "pending" ? "Mercado Pago todavía no confirmó el pago." : undefined;
  }
  const until = me.premium_until;
  if (!until) return undefined;
  if (sub?.cancelled || sub?.status === "cancelled") return cancelledText(until);
  if (sub?.status === "paused") {
    return `La suscripción está pausada. Seguís con Premium hasta el ${formatDay(until)}.`;
  }
  if (sub && canCancel(me) && sub.next_payment_date) {
    return `Se renueva el ${formatDay(sub.next_payment_date)} por ${formatPrice(me.price_ars)}.`;
  }
  return `Hasta el ${formatDay(until)}.`;
}

const TIMES: Readonly<Record<number, string>> = { 1: "Lo normal", 2: "El doble", 3: "El triple" };

/** El chat por día de Premium, frente a «Lo normal» del gratuito: «El triple». */
export function premiumChatText(multiplier: number): string {
  return TIMES[multiplier] ?? `${multiplier} veces lo normal`;
}

/** El fallo de «Ir a Mercado Pago», dicho para quien paga. */
export function checkoutErrorText(error: unknown): string {
  const code = billingErrorCode(error);
  if (code === "subscription_active") return "Ya tenés una suscripción activa.";
  if (code === "checkout_in_progress") return "Ya estamos preparando el pago. Probá en un momento.";
  if (code === "billing_disabled") return BILLING_OFF_TEXT;
  if (code === "payer_email_required") return "Escribí el mail de tu cuenta de Mercado Pago.";
  if (code === "billing_provider_error")
    return "Mercado Pago no respondió. Probá de nuevo en un rato.";
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 422) return "Revisá el mail.";
  if (status === 429) return "Hubo muchos intentos seguidos. Esperá un rato y probá de nuevo.";
  return "No pude abrir el pago. Probá de nuevo.";
}

/** El fallo de la baja. */
export function cancelErrorText(error: unknown): string {
  return billingErrorCode(error) === "no_active_subscription"
    ? "No encontré una suscripción activa."
    : "No pude darte de baja. Probá de nuevo.";
}

/**
 * El aviso de la vuelta del pago, solo si ya hay Premium: un pago sin confirmar lo
 * dice la fila del plan (y no se repite).
 */
export function returnText(me: BillingMe): string | null {
  return me.plan === "premium" ? "Listo, ya tenés Premium." : null;
}

export function returnErrorText(error: unknown): string {
  return billingErrorCode(error) === "billing_disabled"
    ? BILLING_OFF_TEXT
    : "No pude revisar el pago. Probá de nuevo en un rato.";
}

/**
 * El enlace de pago se sigue solo si es https (Mercado Pago). Con los mocks, vuelve a
 * la misma app.
 */
export function isCheckoutUrl(url: string, origin: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    return shouldEnableMocks && parsed.origin === origin;
  } catch {
    return false;
  }
}
