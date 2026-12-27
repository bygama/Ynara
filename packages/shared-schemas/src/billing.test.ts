import { describe, expect, it } from "vitest";
import {
  AdminPlanInSchema,
  AdminPlanOutSchema,
  BillingMeSchema,
  CheckoutInSchema,
  CheckoutOutSchema,
} from "./billing";

const ME = {
  plan: "free",
  premium_until: null,
  billing_enabled: false,
  price_ars: 8500,
  subscription: null,
  usage: { chat_percent: 37, voice_percent: 13, voice_minutes_used: 4, voice_minutes_limit: 30 },
  premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
};

describe("BillingMeSchema", () => {
  it("acepta el plan gratuito con el cobro apagado", () => {
    expect(BillingMeSchema.parse(ME)).toEqual(ME);
  });

  it("acepta Premium con una suscripción dada de baja", () => {
    const premium = {
      ...ME,
      plan: "premium",
      premium_until: "2027-01-16T03:00:00+00:00",
      billing_enabled: true,
      subscription: { status: "cancelled", next_payment_date: null, cancelled: true },
    };
    expect(BillingMeSchema.parse(premium)).toEqual(premium);
  });

  it("rechaza un porcentaje fuera de 0–100, minutos con decimales o un plan desconocido", () => {
    const usage = (patch: Record<string, unknown>) => ({ ...ME, usage: { ...ME.usage, ...patch } });
    expect(BillingMeSchema.safeParse(usage({ chat_percent: 101 })).success).toBe(false);
    expect(BillingMeSchema.safeParse(usage({ voice_percent: 101 })).success).toBe(false);
    expect(BillingMeSchema.safeParse(usage({ voice_minutes_used: 1.5 })).success).toBe(false);
    expect(BillingMeSchema.safeParse({ ...ME, plan: "pro" }).success).toBe(false);
    expect(
      BillingMeSchema.safeParse({
        ...ME,
        premium_usage: { chat_multiplier: 0, voice_minutes_limit: 90 },
      }).success,
    ).toBe(false);
    const { premium_usage: _omitted, ...withoutPremium } = ME;
    expect(BillingMeSchema.safeParse(withoutPremium).success).toBe(false);
    expect(
      BillingMeSchema.safeParse({
        ...ME,
        subscription: { status: "active", next_payment_date: null, cancelled: false },
      }).success,
    ).toBe(false);
  });
});

describe("CheckoutInSchema y CheckoutOutSchema", () => {
  it("el mail es opcional y, si va, tiene que ser un mail", () => {
    expect(CheckoutInSchema.parse({})).toEqual({});
    expect(CheckoutInSchema.parse({ payer_email: " ana@ejemplo.com " })).toEqual({
      payer_email: "ana@ejemplo.com",
    });
    expect(CheckoutInSchema.safeParse({ payer_email: "ana" }).success).toBe(false);
  });

  it("el enlace de pago es una URL", () => {
    expect(
      CheckoutOutSchema.safeParse({ init_point: "https://www.mercadopago.com.ar/x" }).success,
    ).toBe(true);
    expect(CheckoutOutSchema.safeParse({ init_point: "mercadopago" }).success).toBe(false);
  });
});

describe("AdminPlanInSchema y AdminPlanOutSchema", () => {
  it("da Premium hasta una fecha con zona, o lo quita con null", () => {
    expect(
      AdminPlanInSchema.parse({ email: "ana@ejemplo.com", premium_until: "2027-01-16T02:59:59Z" }),
    ).toEqual({ email: "ana@ejemplo.com", premium_until: "2027-01-16T02:59:59Z" });
    expect(
      AdminPlanInSchema.safeParse({ email: "ana@ejemplo.com", premium_until: null }).success,
    ).toBe(true);
    expect(
      AdminPlanInSchema.safeParse({ email: "ana@ejemplo.com", premium_until: "2027-01-16" })
        .success,
    ).toBe(false);
    expect(AdminPlanOutSchema.parse({ plan: "free", premium_until: null })).toEqual({
      plan: "free",
      premium_until: null,
    });
  });
});
