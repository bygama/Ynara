import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
// Las dos cáscaras se reemplazan por marcas: acá solo importa cuál se elige.
vi.mock("@/components/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => (
    <div data-testid="app-shell">{children}</div>
  ),
}));
vi.mock("@/components/frame/FrameShell", () => ({
  FrameShell: ({ children }: { children: ReactNode }) => (
    <div data-testid="frame-shell">{children}</div>
  ),
}));
// Pide el perfil: se prueba aparte (`useSyncTimeZone.test.tsx`).
const syncTimeZone = vi.hoisted(() => vi.fn());
vi.mock("@/features/profile/useSyncTimeZone", () => ({ useSyncTimeZone: syncTimeZone }));
const flags = vi.hoisted(() => ({
  avisos: false,
  checkin: false,
  paidPlan: false,
  newDesign: false,
}));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const { default: AppLayout } = await import("./layout");

beforeEach(() => {
  useUserStore.setState({ onboardingCompleted: true, token: "t" });
});

describe("layout de (app) y el interruptor del diseño nuevo", () => {
  it("apagado: la cáscara de siempre, intacta", async () => {
    flags.newDesign = false;
    render(<AppLayout>contenido</AppLayout>);
    expect(await screen.findByTestId("app-shell")).toHaveTextContent("contenido");
    expect(screen.queryByTestId("frame-shell")).not.toBeInTheDocument();
  });

  it("prendido, mientras valida: el marco vacío, sin el «Cargando…» de siempre a la vista", () => {
    flags.newDesign = true;
    useUserStore.setState({ token: null });
    const { container } = render(<AppLayout>contenido</AppLayout>);
    expect(screen.getByRole("status")).toHaveTextContent("Cargando…");
    expect(screen.getByRole("status")).toHaveClass("sr-only");
    expect(container.querySelector(".y-frame .y-panel .y-main")).not.toBeNull();
    expect(screen.queryByText("contenido")).not.toBeInTheDocument();
    expect(screen.queryByTestId("frame-shell")).not.toBeInTheDocument();
  });

  it("apagado, mientras valida: el «Cargando…» de siempre", () => {
    flags.newDesign = false;
    useUserStore.setState({ token: null });
    const { container } = render(<AppLayout>contenido</AppLayout>);
    expect(screen.getByText("Cargando…")).not.toHaveClass("sr-only");
    expect(container.querySelector(".y-frame")).toBeNull();
  });

  it("prendido: el marco nuevo", () => {
    flags.newDesign = true;
    render(<AppLayout>contenido</AppLayout>);
    expect(screen.getByTestId("frame-shell")).toHaveTextContent("contenido");
    expect(screen.queryByTestId("app-shell")).not.toBeInTheDocument();
  });

  it("alinea el huso solo con la sesión validada", () => {
    flags.newDesign = true;
    const { unmount } = render(<AppLayout>contenido</AppLayout>);
    expect(syncTimeZone).toHaveBeenLastCalledWith(true);
    unmount();
    useUserStore.setState({ token: null });
    render(<AppLayout>contenido</AppLayout>);
    expect(syncTimeZone).toHaveBeenLastCalledWith(false);
  });
});
