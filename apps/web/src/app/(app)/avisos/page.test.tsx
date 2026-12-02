import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Flags mutables: por defecto como en el producto (avisos sin backend, apagados).
const flags = vi.hoisted(() => ({ avisos: false, checkin: false, paidPlan: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

vi.mock("@/features/today/components/AvisosView", () => ({
  AvisosView: () => <div data-testid="avisos-view" />,
}));

const { default: AvisosPage } = await import("./page");

describe("página /avisos", () => {
  beforeEach(() => {
    flags.avisos = false;
  });

  it("sin avisos (no tienen backend) responde 404", () => {
    expect(() => AvisosPage()).toThrow("NEXT_NOT_FOUND");
  });

  it("con los avisos prendidos muestra la pantalla", () => {
    flags.avisos = true;
    render(<AvisosPage />);
    expect(screen.getByTestId("avisos-view")).toBeInTheDocument();
  });
});
