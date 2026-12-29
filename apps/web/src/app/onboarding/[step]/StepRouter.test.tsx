import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Los pasos que el diseño nuevo ya no pide: un borrador o un enlace viejo no quedan trabados. */
vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/features/onboarding/steps/AuthStep", () => ({ AuthStep: () => <p>cuenta</p> }));
vi.mock("@/features/onboarding/steps/ModesStep", () => ({ ModesStep: () => <p>modos</p> }));
vi.mock("@/features/onboarding/steps/MoodStep", () => ({ MoodStep: () => <p>día</p> }));
vi.mock("@/features/onboarding/steps/CalendarStep", () => ({
  CalendarStep: () => <p>calendario</p>,
}));

const { useOnboardingStore } = await import("@/features/onboarding/store");
const { StepRouter } = await import("./StepRouter");

beforeEach(() => {
  nav.replace.mockReset();
  useOnboardingStore.getState().reset();
});

describe("StepRouter, diseño nuevo", () => {
  it.each([
    "dia",
    "sobre-vos",
    "a11y",
  ] as const)("un borrador guardado en «%s» sigue en modos y no vuelve a redirigir", (step) => {
    useOnboardingStore.getState().setStep(step);
    const { container, unmount } = render(<StepRouter step={step} />);
    expect(nav.replace).toHaveBeenCalledWith("/onboarding/modos");
    expect(container).toBeEmptyDOMElement();
    unmount();

    nav.replace.mockReset();
    render(<StepRouter step="modos" />);
    expect(screen.getByText("modos")).toBeInTheDocument();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("el calendario ya no es un paso: vuelve al que toca", () => {
    useOnboardingStore.getState().setStep("nombre");
    render(<StepRouter step="calendario" />);
    expect(nav.replace).toHaveBeenCalledWith("/onboarding/nombre");
    expect(screen.queryByText("calendario")).toBeNull();
  });

  it("no se puede saltar a modos sin pasar por la cuenta", () => {
    render(<StepRouter step="modos" />);
    expect(nav.replace).toHaveBeenCalledWith("/onboarding/auth");
  });
});
