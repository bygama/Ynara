import type { SubscriptionStatus } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api")>()),
  api: { get, post },
}));

const {
  billingErrorCode,
  canCancel,
  cancelSubscription,
  fetchBillingMe,
  startCheckout,
  syncBilling,
} = await import("./api");
const { ApiError } = await import("../../api");

const ME = {
  plan: "free",
  premium_until: null,
  billing_enabled: true,
  price_ars: 8500,
  subscription: null,
  usage: { chat_percent: 37, voice_percent: 13, voice_minutes_used: 4, voice_minutes_limit: 30 },
  premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});

describe("billing", () => {
  it("lee el plan y lo valida", async () => {
    get.mockResolvedValueOnce(ME).mockResolvedValueOnce({ ...ME, plan: "pro" });
    expect(await fetchBillingMe()).toEqual(ME);
    expect(get).toHaveBeenCalledWith("/v1/billing/me");
    await expect(fetchBillingMe()).rejects.toThrow();
  });

  it("el checkout manda el mail solo si va y devuelve el enlace", async () => {
    post.mockResolvedValue({ init_point: "https://www.mercadopago.com.ar/x" });
    expect(await startCheckout()).toEqual({ init_point: "https://www.mercadopago.com.ar/x" });
    expect(post).toHaveBeenLastCalledWith("/v1/billing/checkout", {});
    await startCheckout({ payer_email: "ana@ejemplo.com" });
    expect(post).toHaveBeenLastCalledWith("/v1/billing/checkout", {
      payer_email: "ana@ejemplo.com",
    });
  });

  it("no manda un mail mal escrito", async () => {
    await expect(startCheckout({ payer_email: "ana" })).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it("sync devuelve el plan y cancel no espera cuerpo", async () => {
    post.mockResolvedValueOnce({ ...ME, plan: "premium" }).mockResolvedValueOnce("");
    expect((await syncBilling()).plan).toBe("premium");
    expect(post).toHaveBeenCalledWith("/v1/billing/sync");
    await cancelSubscription();
    expect(post).toHaveBeenLastCalledWith("/v1/billing/cancel");
  });

  it("lee el código de un error de billing, no el texto del rate limit", () => {
    const coded = new ApiError(409, { detail: { code: "subscription_active", message: "Ya." } });
    expect(billingErrorCode(coded)).toBe("subscription_active");
    expect(billingErrorCode(new ApiError(429, { detail: "demasiados intentos" }))).toBeNull();
    expect(billingErrorCode(new Error("x"))).toBeNull();
  });

  it("solo una suscripción autorizada o pausada, sin baja, se puede dar de baja", () => {
    const sub = (status: SubscriptionStatus, cancelled = false) => ({
      subscription: { status, next_payment_date: null, cancelled },
    });
    expect(canCancel({ subscription: null })).toBe(false);
    expect(canCancel(sub("authorized"))).toBe(true);
    expect(canCancel(sub("paused"))).toBe(true);
    expect(canCancel(sub("pending"))).toBe(false);
    expect(canCancel(sub("authorized", true))).toBe(false);
  });
});
