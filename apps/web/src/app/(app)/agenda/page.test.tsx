import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ newDesign: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
vi.mock("@/features/agenda/components/AgendaView", () => ({
  AgendaView: () => <div data-testid="agenda-de-siempre" />,
}));
vi.mock("@/features/agenda/nuevo/AgendaScreen", () => ({
  AgendaScreen: () => <div data-testid="agenda-nuevo" />,
}));

const { default: AgendaPage } = await import("./page");

describe("/agenda y el interruptor del diseño nuevo", () => {
  it("apagado, la vista de siempre", async () => {
    flags.newDesign = false;
    render(<AgendaPage />);
    expect(await screen.findByTestId("agenda-de-siempre")).toBeInTheDocument();
    expect(screen.queryByTestId("agenda-nuevo")).not.toBeInTheDocument();
  });

  it("prendido, la pantalla nueva", () => {
    flags.newDesign = true;
    render(<AgendaPage />);
    expect(screen.getByTestId("agenda-nuevo")).toBeInTheDocument();
    expect(screen.queryByTestId("agenda-de-siempre")).not.toBeInTheDocument();
  });
});
