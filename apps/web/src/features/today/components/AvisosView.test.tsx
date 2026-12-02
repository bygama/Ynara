import { fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAvisosStore } from "../avisosStore";

// next/link → <a> plano para jsdom.
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// Mocks de infraestructura de UI (canvas / GSAP / animaciones).
vi.mock("@/components/ui/LivingField", () => ({
  LivingField: () => null,
}));
vi.mock("@/components/ui/HeroReveal", () => ({
  HeroReveal: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

// useActiveMode: devuelve un modo estable.
vi.mock("@/hooks/useActiveMode", () => ({
  useActiveMode: () => "productividad" as const,
}));

// Aceptar un aviso abre un chat con el pedido cargado: espiamos esa salida.
const startChat = vi.hoisted(() => vi.fn());
vi.mock("@/features/chat/useStartChat", () => ({
  useStartChat: () => startChat,
}));

// Flags mutables: por defecto como en el producto (plan pago apagado).
const flags = vi.hoisted(() => ({ avisos: true, checkin: false, paidPlan: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

// buildAnticipations: dos avisos mock para el smoke.
vi.mock("../anticipations", () => ({
  buildAnticipations: () => [
    {
      id: "aviso-test-001",
      kind: "Anticipación",
      time: "10:30",
      text: "Aviso de prueba uno",
      mode: "productividad",
      actions: [
        { label: "Aceptar", primary: true, prompt: "Pedido de prueba uno" },
        { label: "Ignorar" },
      ],
    },
    {
      id: "aviso-test-002",
      kind: "Recordatorio",
      time: "12:00",
      text: "Aviso de prueba dos",
      mode: "bienestar",
      actions: [
        { label: "Dale", primary: true, prompt: "Pedido de prueba dos" },
        { label: "Más tarde" },
      ],
    },
  ],
}));

const { AvisosView } = await import("./AvisosView");

describe("AvisosView", () => {
  // El estado de avisos resueltos es un store compartido (singleton): reset
  // entre tests para que resolver en uno no filtre al siguiente.
  beforeEach(() => {
    useAvisosStore.getState().reset();
    flags.paidPlan = false;
  });

  it("muestra el header 'Avisos' y el subline con pendientes", () => {
    render(<AvisosView />);
    expect(screen.getByRole("heading", { name: "Avisos" })).toBeInTheDocument();
    expect(screen.getByText(/Ynara se adelanta/)).toBeInTheDocument();
    expect(screen.getByText(/2 cosas para hoy/)).toBeInTheDocument();
  });

  it("renderiza los avisos activos en la sección", () => {
    render(<AvisosView />);
    expect(screen.getByText("Aviso de prueba uno")).toBeInTheDocument();
    expect(screen.getByText("Aviso de prueba dos")).toBeInTheDocument();
  });

  it("aceptar un aviso abre el chat con el pedido cargado, en el modo del aviso", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(startChat).toHaveBeenCalledExactlyOnceWith("productividad", "Pedido de prueba uno");
  });

  it("un aviso aceptado queda en 'Ya vistos' como llevado al chat, sin decir que se resolvió", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));

    const seen = screen.getByRole("region", { name: "Avisos ya vistos" });
    expect(within(seen).getByText("Aviso de prueba uno")).toBeInTheDocument();
    expect(within(seen).getByText("Lo llevaste al chat")).toBeInTheDocument();
    expect(screen.queryByText(/resuelto por vos/i)).not.toBeInTheDocument();
    // Ya no está entre los activos.
    expect(
      within(screen.getByRole("region", { name: "Avisos activos" })).queryByText(
        "Aviso de prueba uno",
      ),
    ).not.toBeInTheDocument();
  });

  it("descartar un aviso lo deja como 'Descartado' y no abre el chat", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Ignorar" }));

    const seen = screen.getByRole("region", { name: "Avisos ya vistos" });
    expect(within(seen).getByText("Descartado")).toBeInTheDocument();
    expect(startChat).not.toHaveBeenCalled();
    expect(screen.queryByText(/resuelto por vos/i)).not.toBeInTheDocument();
  });

  it("'Deshacer' devuelve el aviso descartado a los activos", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Ignorar" }));
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));

    expect(
      within(screen.getByRole("region", { name: "Avisos activos" })).getByText(
        "Aviso de prueba uno",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Avisos ya vistos" })).not.toBeInTheDocument();
  });

  it("un aviso llevado al chat no ofrece 'Deshacer'", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(screen.queryByRole("button", { name: "Deshacer" })).not.toBeInTheDocument();
  });

  it("cuando no quedan avisos activos, el subline dice 'Todo al día.'", () => {
    render(<AvisosView />);
    fireEvent.click(screen.getByRole("button", { name: "Ignorar" }));
    fireEvent.click(screen.getByRole("button", { name: "Más tarde" }));
    expect(screen.getByText("Todo al día.")).toBeInTheDocument();
  });

  it("no nombra el plan pago mientras no exista", () => {
    render(<AvisosView />);
    expect(screen.queryByText(/premium/i)).not.toBeInTheDocument();
  });

  it("con el plan pago prendido muestra la nota de Premium al pie", () => {
    flags.paidPlan = true;
    render(<AvisosView />);
    expect(screen.getByText(/premium suma anticipaciones ilimitadas/i)).toBeInTheDocument();
  });

  it("la sección activa tiene aria-live='polite'", () => {
    render(<AvisosView />);
    expect(screen.getByRole("region", { name: "Avisos activos" })).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });
});
