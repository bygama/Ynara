import { type BillingMe, CheckoutInSchema, type SubscriptionStatus } from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { env } from "@/lib/env";

/**
 * Handlers MSW de los planes (ADR-043), con la forma de `/v1/billing/*`. El estado vive
 * en memoria y arranca de lo que diga `localStorage["ynara.billing.mock"]`:
 *
 * - `plan`: `"free"` (default) o `"premium"`.
 * - `enabled`: el cobro prendido (default `true`, para poder probar el pago).
 * - `sub`: el estado de la suscripción (`"authorized"`, `"paused"`, `"pending"`,
 *   `"cancelled"`) o nada.
 * - `chatLimit` / `voiceLimit`: el chat o la voz responden que se llegó al tope de hoy.
 *
 * El checkout no va a Mercado Pago: su `init_point` vuelve a `/tu?plan=vuelta`, y el
 * `sync` de la vuelta da Premium por un mes.
 */
export const BILLING_MOCK_KEY = "ynara.billing.mock";

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

const PRICE_ARS = 8500;
const DAY_MS = 24 * 60 * 60 * 1000;

type Seed = {
  plan?: "free" | "premium";
  enabled?: boolean;
  sub?: SubscriptionStatus | null;
  chatLimit?: boolean;
  voiceLimit?: boolean;
};

/** Lo sembrado en `localStorage` (vacío si no hay o no se entiende). */
export function billingMockSeed(): Seed {
  try {
    const raw = globalThis.localStorage?.getItem(BILLING_MOCK_KEY);
    const seed: unknown = raw ? JSON.parse(raw) : {};
    return seed && typeof seed === "object" ? (seed as Seed) : {};
  } catch {
    return {};
  }
}

type State = { enabled: boolean; premiumUntil: string | null; sub: SubscriptionStatus | null };

function initialState(): State {
  const seed = billingMockSeed();
  const premium = seed.plan === "premium";
  return {
    enabled: seed.enabled !== false,
    premiumUntil: premium ? new Date(Date.now() + 31 * DAY_MS).toISOString() : null,
    sub: seed.sub ?? null,
  };
}

let state: State | null = null;
const current = (): State => {
  state ??= initialState();
  return state;
};

/** Vuelve el plan del mock a lo sembrado (tests). */
export function resetBillingMocks(): void {
  state = null;
}

function me(): BillingMe {
  const s = current();
  const premium = s.premiumUntil !== null && new Date(s.premiumUntil).getTime() > Date.now();
  const nextPayment =
    s.sub === "authorized" && s.premiumUntil
      ? new Date(new Date(s.premiumUntil).getTime() - 3 * DAY_MS).toISOString()
      : null;
  return {
    plan: premium ? "premium" : "free",
    premium_until: s.premiumUntil,
    billing_enabled: s.enabled,
    price_ars: PRICE_ARS,
    subscription: s.sub
      ? { status: s.sub, next_payment_date: nextPayment, cancelled: s.sub === "cancelled" }
      : null,
    usage: premium
      ? { chat_percent: 12, voice_percent: 4, voice_minutes_used: 4, voice_minutes_limit: 90 }
      : { chat_percent: 37, voice_percent: 13, voice_minutes_used: 4, voice_minutes_limit: 30 },
    premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
  };
}

const fail = (status: number, code: string, message: string) =>
  HttpResponse.json({ detail: { code, message } }, { status });

/** Una suscripción que todavía puede cobrar (o está por empezar). */
const alive = (s: State) => s.sub === "pending" || s.sub === "authorized" || s.sub === "paused";

const disabled = () => fail(404, "billing_disabled", "Todavía no se puede pagar desde la app.");

export const billingHandlers = [
  http.get(apiUrl("/v1/billing/me"), () => HttpResponse.json(me())),

  http.post(apiUrl("/v1/billing/checkout"), async ({ request }) => {
    const s = current();
    if (!s.enabled) return disabled();
    const parsed = CheckoutInSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return HttpResponse.json({ detail: [{ msg: "mail inválido" }] }, { status: 422 });
    }
    if (s.sub === "authorized") {
      return fail(409, "subscription_active", "Ya tenés una suscripción activa.");
    }
    s.sub = "pending";
    const origin = globalThis.location?.origin ?? "http://localhost:3000";
    return HttpResponse.json(
      { init_point: `${origin}/tu?plan=vuelta&preapproval_id=mock` },
      { status: 201 },
    );
  }),

  // Con el cobro apagado, la vuelta y la baja igual responden si hay una suscripción viva.
  http.post(apiUrl("/v1/billing/sync"), () => {
    const s = current();
    if (!s.enabled && !alive(s)) return disabled();
    if (s.sub === "pending") {
      s.sub = "authorized";
      s.premiumUntil = new Date(Date.now() + 33 * DAY_MS).toISOString();
    }
    return HttpResponse.json(me());
  }),

  http.post(apiUrl("/v1/billing/cancel"), () => {
    const s = current();
    if (!s.enabled && !alive(s)) return disabled();
    if (!alive(s)) {
      return fail(404, "no_active_subscription", "No tenés una suscripción activa.");
    }
    s.sub = "cancelled";
    return new HttpResponse(null, { status: 204 });
  }),
];
