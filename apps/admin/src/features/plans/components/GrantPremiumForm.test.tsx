import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminPlanOut } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * «Dar Premium»: manda el mail y el fin del día elegido (o `null` para quitarlo), y
 * dice el plan que quedó. El hook se reemplaza: acá se prueba el formulario, no la red.
 */

const grant = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  isError: false,
  error: null as unknown,
  data: undefined as AdminPlanOut | undefined,
}));

vi.mock("../hooks/useGrantPremium", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useGrantPremium")>()),
  useGrantPremium: () => grant,
}));

const { GrantPremiumForm } = await import("./GrantPremiumForm");

beforeEach(() => {
  grant.mutate.mockReset();
  grant.isError = false;
  grant.error = null;
  grant.data = undefined;
});

describe("GrantPremiumForm", () => {
  it("da Premium hasta el fin del día elegido", async () => {
    const user = userEvent.setup();
    render(<GrantPremiumForm />);
    await user.type(screen.getByLabelText("Mail de la cuenta"), "ana@ejemplo.com");
    await user.type(screen.getByLabelText("Hasta"), "2099-01-16");
    await user.click(screen.getByRole("button", { name: "Dar Premium" }));

    expect(grant.mutate).toHaveBeenCalledWith({
      email: "ana@ejemplo.com",
      premium_until: new Date("2099-01-16T23:59:59").toISOString(),
    });
  });

  it("sin fecha, o con una pasada, no manda nada y lo dice", async () => {
    const user = userEvent.setup();
    render(<GrantPremiumForm />);
    await user.type(screen.getByLabelText("Mail de la cuenta"), "ana@ejemplo.com");
    await user.click(screen.getByRole("button", { name: "Dar Premium" }));
    expect(screen.getByText("Elegí hasta qué día.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Hasta"), "2001-01-16");
    await user.click(screen.getByRole("button", { name: "Dar Premium" }));
    expect(screen.getByText("La fecha tiene que ser a futuro.")).toBeInTheDocument();
    expect(grant.mutate).not.toHaveBeenCalled();
  });

  it("quitar Premium manda null", async () => {
    const user = userEvent.setup();
    render(<GrantPremiumForm />);
    expect(screen.getByRole("button", { name: "Quitar Premium" })).toBeDisabled();
    await user.type(screen.getByLabelText("Mail de la cuenta"), "ana@ejemplo.com");
    await user.click(screen.getByRole("button", { name: "Quitar Premium" }));
    expect(grant.mutate).toHaveBeenCalledWith({ email: "ana@ejemplo.com", premium_until: null });
  });

  it("dice el plan que quedó, o el fallo, en una región aria-live", () => {
    grant.data = { plan: "free", premium_until: null };
    const { unmount } = render(<GrantPremiumForm />);
    const done = screen.getByText("Listo: la cuenta quedó en el plan gratuito.");
    expect(done.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    unmount();

    grant.isError = true;
    grant.error = new Error("red");
    render(<GrantPremiumForm />);
    expect(
      screen.getByText("No pudimos cambiar el plan. Reintentá en un momento."),
    ).toBeInTheDocument();
  });
});
