import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ newDesign: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
vi.mock("@/features/today/components/HoyView", () => ({
  HoyView: () => <div data-testid="hoy-de-siempre" />,
}));
vi.mock("@/features/today/nuevo/HoyScreen", () => ({
  HoyScreen: () => <div data-testid="hoy-nuevo" />,
}));

const { default: HoyPage } = await import("./page");

describe("/hoy y el interruptor del diseño nuevo", () => {
  it("apagado, la vista de siempre", async () => {
    flags.newDesign = false;
    render(<HoyPage />);
    expect(await screen.findByTestId("hoy-de-siempre")).toBeInTheDocument();
    expect(screen.queryByTestId("hoy-nuevo")).not.toBeInTheDocument();
  });

  it("prendido, la pantalla nueva", () => {
    flags.newDesign = true;
    render(<HoyPage />);
    expect(screen.getByTestId("hoy-nuevo")).toBeInTheDocument();
    expect(screen.queryByTestId("hoy-de-siempre")).not.toBeInTheDocument();
  });
});
