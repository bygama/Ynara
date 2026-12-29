import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// El contador de pasos con y sin «Traé tu calendario» (ADR-041), que solo es un paso en el
// diseño de siempre: se cuenta mientras se ofrece, y deja de contarse si el backend dice que
// no está disponible. El diseño nuevo pide tres pasos, siempre.
const replace = vi.fn();
let pathname = "/onboarding/calendario";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => pathname,
}));
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));
const flags = vi.hoisted(() => ({
  newDesign: false,
  avisos: false,
  checkin: false,
  paidPlan: false,
}));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
const testEnv = vi.hoisted(() => ({
  NEXT_PUBLIC_API_URL: "http://localhost:8080",
  NEXT_PUBLIC_ENABLE_MOCKS: false,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: "client-id" as string | undefined,
  NEXT_PUBLIC_NEW_DESIGN: true,
}));
vi.mock("@/lib/env", () => ({ env: testEnv, shouldEnableMocks: false }));
const get = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get },
}));

const STATE = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};

/** Los pasos se arman al cargar el módulo: cada diseño se carga aparte. */
async function renderLayout(
  newDesign: boolean,
  step: "nombre" | "sobre-vos" = "nombre",
  { finished = false } = {},
) {
  flags.newDesign = newDesign;
  vi.resetModules();
  const { useOnboardingStore } = await import("@/features/onboarding/store");
  const { useUserStore } = await import("@/stores/user");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { default: OnboardingLayout } = await import("./layout");
  useUserStore.getState().reset();
  const ob = useOnboardingStore.getState();
  ob.reset();
  ob.setAuth({ userId: "u1", token: "t1", mode: "signup" });
  ob.setStep(step);
  const { useCelebrationStore } = await import("@/features/onboarding/celebration");
  if (finished) {
    useUserStore.getState().setAuth({ userId: "u1", token: "t1" });
    useUserStore.getState().completeOnboarding();
    useCelebrationStore.getState().start();
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OnboardingLayout>
        <p>paso</p>
      </OnboardingLayout>
    </QueryClientProvider>,
  );
  return { useCelebrationStore };
}

const progress = (now: number, max: number) =>
  waitFor(() => {
    const dots = screen.getByRole("progressbar", { name: "Progreso del onboarding" });
    expect(dots).toHaveAttribute("aria-valuenow", String(now));
    expect(dots).toHaveAttribute("aria-valuemax", String(max));
  });

beforeEach(() => {
  get.mockReset();
  replace.mockReset();
  pathname = "/onboarding/nombre";
  testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id";
});

describe("contador de pasos con el calendario, diseño de siempre", () => {
  it("disponible: el calendario es el paso 2 de 7 y el nombre pasa a ser el 3", async () => {
    pathname = "/onboarding/calendario";
    get.mockResolvedValue(STATE);
    await renderLayout(false);
    await progress(2, 7);
  });

  it("el nombre cuenta 3 de 7 con el calendario ofrecido", async () => {
    get.mockResolvedValue(STATE);
    await renderLayout(false);
    await progress(3, 7);
  });

  it("no disponible: sigue contando 6 y el nombre es el paso 2", async () => {
    get.mockResolvedValue({ ...STATE, available: false });
    await renderLayout(false);
    await progress(2, 6);
  });

  it("sin Client ID no hay paso extra", async () => {
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    await renderLayout(false);
    await progress(2, 6);
  });
});

describe("contador de pasos, diseño nuevo", () => {
  it("son tres, con Google disponible, y ni pregunta por el calendario", async () => {
    get.mockResolvedValue(STATE);
    await renderLayout(true);
    expect(await screen.findByText("Paso 2 de 3")).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it("un borrador que quedó en un paso que ya no se pide cuenta como el último", async () => {
    pathname = "/onboarding/modos";
    await renderLayout(true, "sobre-vos");
    expect(await screen.findByText("Paso 3 de 3")).toBeInTheDocument();
  });

  it("el cierre vive en modos: ahí no manda a Hoy; en otra ruta, sí", async () => {
    pathname = "/onboarding/modos";
    const { useCelebrationStore } = await renderLayout(true, "nombre", { finished: true });
    expect(screen.getByText("paso")).toBeInTheDocument();
    expect(useCelebrationStore.getState().celebrating).toBe(true);
    expect(replace).not.toHaveBeenCalled();
    cleanup();

    pathname = "/onboarding/nombre";
    await renderLayout(true, "nombre", { finished: true });
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/hoy"));
  });
});
