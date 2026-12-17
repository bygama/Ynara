import type { BillingMe } from "@ynara/shared-schemas";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "http://localhost:8080" },
  shouldEnableMocks: false,
}));

const { ApiError } = await import("@/lib/api");
const { checkoutErrorText, formatPrice, isCheckoutUrl, planSubText, premiumLeadText, usageText } =
  await import("./copy");

const UNTIL = "2027-01-16T12:00:00Z";
const FREE: BillingMe = {
  plan: "free",
  premium_until: null,
  billing_enabled: true,
  price_ars: 6900,
  subscription: null,
  usage: { chat_percent: 37, voice_minutes_used: 4, voice_minutes_limit: 30 },
  premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
};
const premium = (subscription: BillingMe["subscription"]): BillingMe => ({
  ...FREE,
  plan: "premium",
  premium_until: UNTIL,
  subscription,
});

describe("textos del plan", () => {
  it("el precio y el uso, con el espacio duro antes de la unidad", () => {
    expect(formatPrice(6900)).toBe("$6.900");
    expect(usageText(FREE.usage)).toBe("Usaste 37\u00a0% del chat y 4 de 30\u00a0min de voz.");
  });

  it("lo que trae Premium, con números", () => {
    expect(premiumLeadText({ chat_multiplier: 3, voice_minutes_limit: 90 })).toBe(
      "El triple de chat y 90\u00a0min de voz por día. Las mismas funciones que el plan gratuito.",
    );
    expect(premiumLeadText({ chat_multiplier: 2, voice_minutes_limit: 60 })).toBe(
      "El doble de chat y 60\u00a0min de voz por día. Las mismas funciones que el plan gratuito.",
    );
    expect(premiumLeadText({ chat_multiplier: 5, voice_minutes_limit: 90 })).toBe(
      "5 veces más chat y 90\u00a0min de voz por día. Las mismas funciones que el plan gratuito.",
    );
  });

  it("una bajada por estado", () => {
    expect(planSubText(FREE)).toBeUndefined();
    expect(
      planSubText({
        ...FREE,
        subscription: { status: "pending", next_payment_date: null, cancelled: false },
      }),
    ).toBe("Mercado Pago todavía no confirmó el pago.");
    expect(planSubText(premium(null))).toBe("Hasta el 16/1.");
    expect(
      planSubText(
        premium({
          status: "authorized",
          next_payment_date: "2027-01-13T12:00:00Z",
          cancelled: false,
        }),
      ),
    ).toBe("Se renueva el 13/1 por $6.900.");
    expect(
      planSubText(premium({ status: "cancelled", next_payment_date: null, cancelled: true })),
    ).toBe("Te diste de baja. Seguís con Premium hasta el 16/1.");
    expect(
      planSubText(premium({ status: "paused", next_payment_date: null, cancelled: false })),
    ).toBe("La suscripción está pausada. Seguís con Premium hasta el 16/1.");
  });

  it("el fallo del pago, por código o por estado", () => {
    const coded = (status: number, code: string) =>
      new ApiError(status, { detail: { code, message: "x" } });
    expect(checkoutErrorText(coded(409, "subscription_active"))).toBe(
      "Ya tenés una suscripción activa.",
    );
    expect(checkoutErrorText(coded(409, "checkout_in_progress"))).toBe(
      "Ya estamos preparando el pago. Probá en un momento.",
    );
    expect(checkoutErrorText(coded(502, "billing_provider_error"))).toBe(
      "Mercado Pago no respondió. Probá de nuevo en un rato.",
    );
    expect(checkoutErrorText(new ApiError(429, { detail: "demasiados intentos" }))).toBe(
      "Hubo muchos intentos seguidos. Esperá un rato y probá de nuevo.",
    );
    expect(checkoutErrorText(new Error("red"))).toBe("No pude abrir el pago. Probá de nuevo.");
  });

  it("solo se sigue un enlace de pago https", () => {
    expect(isCheckoutUrl("https://www.mercadopago.com.ar/x", "http://localhost:3000")).toBe(true);
    expect(isCheckoutUrl("http://localhost:3000/tu?plan=vuelta", "http://localhost:3000")).toBe(
      false,
    );
    expect(isCheckoutUrl("javascript:alert(1)", "http://localhost:3000")).toBe(false);
  });
});
