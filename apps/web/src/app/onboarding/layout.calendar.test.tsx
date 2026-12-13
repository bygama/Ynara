import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// El contador de pasos con y sin «Traé tu calendario» (ADR-041): se cuenta como un paso más
// mientras se ofrece, y deja de contarse si el backend dice que no está disponible.
let pathname = "/onboarding/calendario";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => pathname,
}));
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));
vi.mock("@/lib/features", () => ({
  FEATURES: { newDesign: true, avisos: false, checkin: false, paidPlan: false },
}));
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

const { useOnboardingStore } = await import("@/features/onboarding/store");
const { useUserStore } = await import("@/stores/user");
const { default: OnboardingLayout } = await import("./layout");

const STATE = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};

beforeEach(() => {
  get.mockReset();
  useUserStore.getState().reset();
  const ob = useOnboardingStore.getState();
  ob.reset();
  ob.setAuth({ userId: "u1", token: "t1", mode: "signup" });
  ob.setStep("nombre");
});

function renderLayout() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OnboardingLayout>
        <p>paso</p>
      </OnboardingLayout>
    </QueryClientProvider>,
  );
}

describe("contador de pasos con el calendario", () => {
  it("disponible: el calendario es el paso 2 de 7 y el nombre pasa a ser el 3", async () => {
    get.mockResolvedValue(STATE);
    renderLayout();
    expect(await screen.findByText("Paso 2 de 7")).toBeInTheDocument();
  });

  it("el nombre cuenta 3 de 7 con el calendario ofrecido", async () => {
    pathname = "/onboarding/nombre";
    get.mockResolvedValue(STATE);
    renderLayout();
    expect(await screen.findByText("Paso 3 de 7")).toBeInTheDocument();
    pathname = "/onboarding/calendario";
  });

  it("no disponible: sigue contando 6 y el nombre es el paso 2", async () => {
    pathname = "/onboarding/nombre";
    get.mockResolvedValue({ ...STATE, available: false });
    renderLayout();
    expect(await screen.findByText("Paso 2 de 6")).toBeInTheDocument();
    pathname = "/onboarding/calendario";
  });

  it("sin Client ID no hay paso extra", () => {
    pathname = "/onboarding/nombre";
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = undefined;
    renderLayout();
    expect(screen.getByText("Paso 2 de 6")).toBeInTheDocument();
    testEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client-id";
    pathname = "/onboarding/calendario";
  });
});
