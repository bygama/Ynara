import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Cierre del onboarding de punta a punta dentro del layout (issue #180): el
// layout envuelve al A11yStep real y al hook real; solo se mockea el borde
// (`submitOnboarding`, el router y el canvas del fondo).
const submitOnboarding = vi.fn();
vi.mock("@ynara/core/features/onboarding", async () => {
  const actual = await vi.importActual<typeof import("@ynara/core/features/onboarding")>(
    "@ynara/core/features/onboarding",
  );
  return { ...actual, submitOnboarding: (...args: unknown[]) => submitOnboarding(...args) };
});

const replace = vi.fn();
const push = vi.fn();
let pathname = "/onboarding/a11y";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push }),
  usePathname: () => pathname,
}));

// jsdom no tiene canvas 2D: el fondo vivo no aporta nada a este flujo.
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));

const { clearEntryPath, saveEntryPath } = await import("@/lib/entryPath");
const { useUserStore } = await import("@/stores/user");
const { useOnboardingStore } = await import("@/features/onboarding/store");
const { useCelebrationStore } = await import("@/features/onboarding/celebration");
const { A11yStep } = await import("@/features/onboarding/steps/A11yStep");
const { default: OnboardingLayout } = await import("./layout");

function flow(qc: QueryClient, child: ReactNode = <A11yStep />) {
  return (
    <QueryClientProvider client={qc}>
      <OnboardingLayout>{child}</OnboardingLayout>
    </QueryClientProvider>
  );
}

function renderFlow() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(flow(qc));
}

beforeEach(() => {
  pathname = "/onboarding/a11y";
  submitOnboarding.mockReset();
  replace.mockClear();
  push.mockClear();
  useUserStore.getState().reset();
  useCelebrationStore.getState().end();
  const ob = useOnboardingStore.getState();
  ob.reset();
  ob.setDisplayName("Mateo");
  ob.setAuth({ userId: "u1", token: "t1", mode: "signup" });
  ob.setStep("a11y");
});

describe("OnboardingLayout", () => {
  it("al completar muestra el outro y recién después navega una vez a /hoy?welcome=true", async () => {
    submitOnboarding.mockResolvedValue({
      displayName: "Mateo",
      mood: ["tranquilo"],
      moodFreeText: undefined,
      interestedModes: ["productividad"],
      a11y: { textSize: "md", highContrast: false, motion: "auto" },
    });
    const user = userEvent.setup();
    renderFlow();

    await user.click(screen.getByRole("button", { name: /^Listo$/i }));

    // El outro monta aunque el user store ya diga onboarding completo + token.
    expect(await screen.findByText(/te estoy esperando/i)).toBeInTheDocument();
    expect(useUserStore.getState().onboardingCompleted).toBe(true);
    expect(replace).not.toHaveBeenCalled();
    // El draft ya se reseteó, pero el progreso sigue en el último paso.
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "6");

    // Pasado el hold del outro (1.5s), una sola navegación y con el toast.
    await waitFor(() => expect(replace).toHaveBeenCalled(), { timeout: 3000 });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/hoy?welcome=true");
  });

  it("al desmontarse cierra la celebración: volver a /onboarding redirige a /hoy", async () => {
    useCelebrationStore.getState().start();
    useUserStore.getState().setAuth({ userId: "u1", token: "t1", refreshToken: null });
    useUserStore.getState().completeOnboarding();

    const first = renderFlow();
    expect(replace).not.toHaveBeenCalled();
    first.unmount();
    expect(useCelebrationStore.getState().celebrating).toBe(false);

    const second = renderFlow();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
    expect(second.container).toBeEmptyDOMElement();
  });

  it("volver atrás durante el outro cierra la celebración y redirige a /hoy", async () => {
    submitOnboarding.mockResolvedValue({
      displayName: "Mateo",
      mood: ["tranquilo"],
      moodFreeText: undefined,
      interestedModes: ["productividad"],
      a11y: { textSize: "md", highContrast: false, motion: "auto" },
    });
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const view = render(flow(qc));
    await user.click(screen.getByRole("button", { name: /^Listo$/i }));
    expect(await screen.findByText(/te estoy esperando/i)).toBeInTheDocument();

    // El back del navegador cambia de paso sin desmontar el layout compartido.
    pathname = "/onboarding/sobre-vos";
    view.rerender(flow(qc, <p>otro paso</p>));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
    expect(useCelebrationStore.getState().celebrating).toBe(false);
  });

  it("una celebración que quedó abierta sin el outro no frena el redirect", async () => {
    // El POST resolvió después de que la persona dejó el paso a11y.
    useCelebrationStore.getState().start();
    useUserStore.getState().setAuth({ userId: "u1", token: "t1", refreshToken: null });
    useUserStore.getState().completeOnboarding();
    pathname = "/onboarding/auth";

    const { container } = renderFlow();

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
    expect(container).toBeEmptyDOMElement();
  });

  it("si venía de un acceso del ícono, al entrar va ahí", async () => {
    saveEntryPath("/recordar");
    useUserStore.getState().setAuth({ userId: "u1", token: "t1" });
    useUserStore.getState().completeOnboarding();
    renderFlow();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/recordar"));
    clearEntryPath();
  });

  it("un user que ya completó el onboarding no ve los pasos y va a /hoy", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "t1", refreshToken: null });
    useUserStore.getState().completeOnboarding();

    const { container } = renderFlow();

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
    expect(container).toBeEmptyDOMElement();
  });
});
