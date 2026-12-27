import { render, screen } from "@testing-library/react";
import type { Plan } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El tope de hoy del chat: el mensaje de siempre y, con el plan pago prendido y el plan
 * gratuito, «Pasar a Premium». Apagado, el tope no pide `/v1/billing/me`.
 */

const flags = vi.hoisted(() => ({ paidPlan: true, newDesign: true }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const plan = vi.hoisted(() => ({ value: "free" as Plan | undefined }));
const useBillingMe = vi.hoisted(() =>
  vi.fn(() => ({ data: plan.value ? { plan: plan.value } : undefined, isPending: !plan.value })),
);
vi.mock("@ynara/core/features/billing", () => ({ useBillingMe }));

const LIMIT = "Llegaste al límite de hoy. Podés seguir mañana.";

async function renderFailure(errorCode: string) {
  vi.resetModules();
  const { TurnFailure } = await import("@/features/chat/components/TurnFailure");
  render(<TurnFailure errorCode={errorCode} />);
}

beforeEach(() => {
  flags.paidPlan = true;
  flags.newDesign = true;
  plan.value = "free";
  useBillingMe.mockClear();
});

describe("el tope del chat con el plan pago", () => {
  it("con el plan gratuito, el mensaje y el enlace a Premium", async () => {
    await renderFailure("daily_limit_reached");
    expect(screen.getByText(LIMIT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pasar a Premium" })).toHaveAttribute(
      "href",
      "/tu?plan=premium&desde=tope",
    );
  });

  it("con Premium, solo el mensaje", async () => {
    plan.value = "premium";
    await renderFailure("daily_limit_reached");
    expect(screen.getByText(LIMIT)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("mientras llega el plan, el lugar del enlace queda guardado y oculto", async () => {
    plan.value = undefined;
    await renderFailure("daily_limit_reached");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Pasar a Premium", { ignore: "a" })).toHaveClass("invisible");
  });

  it("otro fallo no ofrece Premium ni pregunta el plan", async () => {
    await renderFailure("rate_limited");
    expect(screen.queryByRole("link")).toBeNull();
    expect(useBillingMe).not.toHaveBeenCalled();
  });

  it("con el plan pago apagado, el mensaje de siempre y ningún pedido", async () => {
    flags.paidPlan = false;
    await renderFailure("daily_limit_reached");
    expect(screen.getByText(LIMIT)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(useBillingMe).not.toHaveBeenCalled();
  });
});
