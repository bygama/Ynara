import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El cierre del onboarding con el diseño nuevo: con el perfil ya guardado, la guía de uso
 * va antes del cierre de siempre. Con el diseño de siempre, el cierre va directo (lo
 * cubre `A11yStep.test.tsx`).
 */

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const hook = vi.hoisted(() => ({
  complete: vi.fn(),
  triggerOutroComplete: vi.fn(),
  isPending: false,
  isCelebrating: false,
  error: null as string | null,
}));
vi.mock("../hooks/useCompleteOnboarding", () => ({
  useCompleteOnboarding: () => hook,
}));

const { A11yStep } = await import("./A11yStep");

beforeEach(() => {
  hook.isCelebrating = false;
  hook.complete.mockClear();
  hook.triggerOutroComplete.mockClear();
});

describe("A11yStep — diseño nuevo", () => {
  it("antes de guardar, el paso de siempre (sin la guía)", () => {
    render(<A11yStep />);
    expect(screen.getByRole("heading", { level: 1, name: /cómo se lee/i })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Cómo usar Ynara" })).toBeNull();
  });

  it("guardado, muestra la guía y no el cierre", () => {
    hook.isCelebrating = true;
    render(<A11yStep />);
    expect(screen.getByRole("heading", { level: 1, name: "Hablame como quieras" })).toHaveFocus();
    expect(screen.queryByText("Listo, te estoy esperando.")).toBeNull();
  });

  it("saltar la guía lleva al cierre", async () => {
    hook.isCelebrating = true;
    render(<A11yStep />);
    await userEvent.click(screen.getByRole("button", { name: "Saltar" }));
    expect(screen.getByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Cómo usar Ynara" })).toBeNull();
  });

  it("terminar la guía lleva al cierre, que después navega", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      hook.isCelebrating = true;
      render(<A11yStep />);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const action = screen.getByRole("button", { name: "Siguiente" });
      for (let i = 0; i < 3; i += 1) await user.click(action);
      await user.click(screen.getByRole("button", { name: "Empezar" }));
      expect(screen.getByText("Listo, te estoy esperando.")).toBeInTheDocument();
      // La guía no toca la navegación: el cierre de siempre la hace al terminar.
      expect(hook.triggerOutroComplete).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1500);
      expect(hook.triggerOutroComplete).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
