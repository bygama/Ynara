import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Flags mutables: por defecto como en el producto (lo que no tiene backend, apagado).
const flags = vi.hoisted(() => ({ avisos: false, checkin: false, paidPlan: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

// Infraestructura de UI (canvas / GSAP).
vi.mock("@/components/ui/LivingField", () => ({
  LivingField: () => null,
}));
vi.mock("@/components/ui/HeroReveal", () => ({
  HeroReveal: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("@/hooks/useActiveMode", () => ({
  useActiveMode: () => "productividad" as const,
}));

// Cada sección se reemplaza por una marca: acá solo importa cuáles monta Hoy.
vi.mock("./AnticipationsSection", () => ({
  AnticipationsSection: () => <div data-testid="avisos" />,
}));
vi.mock("./CheckinSection", () => ({
  CheckinSection: () => <div data-testid="checkin" />,
}));
vi.mock("./HoyHeader", () => ({
  HoyHeader: () => <div data-testid="header" />,
}));
vi.mock("./HoyHub", () => ({
  HoyHub: () => <div data-testid="hub" />,
}));
vi.mock("./OfflineBanner", () => ({
  OfflineBanner: () => null,
}));
vi.mock("./PrioritiesSection", () => ({
  PrioritiesSection: () => <div data-testid="prioridades" />,
}));
vi.mock("./RecapSection", () => ({
  RecapSection: () => <div data-testid="recap" />,
}));
vi.mock("./SuggestionsSection", () => ({
  SuggestionsSection: () => <div data-testid="sugerencias" />,
}));

const { HoyView } = await import("./HoyView");

describe("HoyView", () => {
  beforeEach(() => {
    flags.avisos = false;
    flags.checkin = false;
  });

  it("muestra lo que sale del backend: prioridades, sugerencias y recap", () => {
    render(<HoyView />);
    expect(screen.getByTestId("prioridades")).toBeInTheDocument();
    expect(screen.getByTestId("sugerencias")).toBeInTheDocument();
    expect(screen.getByTestId("recap")).toBeInTheDocument();
  });

  it("no monta el check-in ni los avisos mientras no tengan backend", () => {
    render(<HoyView />);
    expect(screen.queryByTestId("checkin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("avisos")).not.toBeInTheDocument();
  });

  it("con los avisos prendidos suma la sección de anticipaciones", () => {
    flags.avisos = true;
    render(<HoyView />);
    expect(screen.getByTestId("avisos")).toBeInTheDocument();
    expect(screen.queryByTestId("checkin")).not.toBeInTheDocument();
  });

  it("con el check-in prendido suma su sección", () => {
    flags.checkin = true;
    render(<HoyView />);
    expect(screen.getByTestId("checkin")).toBeInTheDocument();
  });
});
