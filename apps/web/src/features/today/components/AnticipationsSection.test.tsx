import { fireEvent, render, screen } from "@testing-library/react";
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

// Aceptar un aviso abre un chat con el pedido cargado: espiamos esa salida.
const startChat = vi.hoisted(() => vi.fn());
vi.mock("@/features/chat/useStartChat", () => ({
  useStartChat: () => startChat,
}));

vi.mock("../anticipations", () => ({
  buildAnticipations: () => [
    {
      id: "aviso-test-001",
      kind: "Sugerencia",
      time: "15:00",
      text: "Aviso de prueba",
      mode: "estudio",
      actions: [
        { label: "Armalo", primary: true, prompt: "Pedido de prueba" },
        { label: "Más tarde" },
      ],
    },
  ],
}));

const { AnticipationsSection } = await import("./AnticipationsSection");

describe("AnticipationsSection", () => {
  // El store de avisos es compartido (singleton): reset entre tests.
  beforeEach(() => {
    useAvisosStore.getState().reset();
  });

  it("aceptar abre el chat con el pedido, en el modo del aviso, y saca la card de Hoy", () => {
    render(<AnticipationsSection />);
    fireEvent.click(screen.getByRole("button", { name: "Armalo" }));

    expect(startChat).toHaveBeenCalledExactlyOnceWith("estudio", "Pedido de prueba");
    expect(useAvisosStore.getState().resolved.get("aviso-test-001")).toBe("chat");
    expect(screen.queryByText("Aviso de prueba")).not.toBeInTheDocument();
  });

  it("descartar saca la card de Hoy sin abrir el chat", () => {
    render(<AnticipationsSection />);
    fireEvent.click(screen.getByRole("button", { name: "Más tarde" }));

    expect(startChat).not.toHaveBeenCalled();
    expect(useAvisosStore.getState().resolved.get("aviso-test-001")).toBe("descartado");
    expect(screen.queryByText("Aviso de prueba")).not.toBeInTheDocument();
  });

  it("el acceso a todos los avisos sigue aunque no queden cards", () => {
    render(<AnticipationsSection />);
    fireEvent.click(screen.getByRole("button", { name: "Más tarde" }));

    expect(screen.getByRole("link", { name: "Ver todos los avisos" })).toHaveAttribute(
      "href",
      "/avisos",
    );
  });
});
