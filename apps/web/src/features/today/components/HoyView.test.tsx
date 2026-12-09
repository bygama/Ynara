import { act, render, screen } from "@testing-library/react";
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
    window.history.replaceState(null, "", "/hoy");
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

  it("el toast de bienvenida sigue visible cuando un re-render llega después de limpiar la URL", () => {
    window.history.replaceState(null, "", "/hoy?welcome=true");
    const view = render(<HoyView />);
    expect(screen.getByText("Listo, ya podés arrancar.")).toBeInTheDocument();
    // El router de Next re-renderiza tras montar: la bienvenida tiene que seguir.
    view.rerender(<HoyView />);
    // Sigue entrando, no saliendo (al ocultarse el toast anima la salida 200ms).
    const box = screen.getByText("Listo, ya podés arrancar.").parentElement as HTMLElement;
    expect(box.className).toContain("anim-toast-in");
  });

  it("al cerrarse el toast de bienvenida limpia el query param", () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, "", "/hoy?welcome=true");
      render(<HoyView />);
      expect(window.location.search).toBe("?welcome=true");
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(window.location.search).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
