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

  it("prendido: el marco nuevo", () => {
    flags.newDesign = true;
    render(<AppLayout>contenido</AppLayout>);
    expect(screen.getByTestId("frame-shell")).toHaveTextContent("contenido");
    expect(screen.queryByTestId("app-shell")).not.toBeInTheDocument();
  });
});
