import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Anticipation } from "../anticipations";
import { AnticipationCard } from "./AnticipationCard";

const PROMPT = "Bloqueame 90 minutos de foco para la propuesta.";

const base: Anticipation = {
  id: "ant-test-001",
  kind: "Anticipación",
  time: "10:30",
  text: "Tenés 90 min libres antes de la reunión. ¿Bloqueo un tiempo de foco para la propuesta?",
  mode: "productividad",
  actions: [{ label: "Sí, bloquealo", primary: true, prompt: PROMPT }, { label: "Ahora no" }],
};

function renderCard(anticipation: Anticipation = base) {
  const onAccept = vi.fn();
  const onDismiss = vi.fn();
  const { container } = render(
    <AnticipationCard anticipation={anticipation} onAccept={onAccept} onDismiss={onDismiss} />,
  );
  return { onAccept, onDismiss, container };
}

describe("AnticipationCard", () => {
  it("muestra el texto y la hora de la anticipación", () => {
    renderCard();
    expect(screen.getByText(base.text)).toBeInTheDocument();
    expect(screen.getByText("10:30")).toBeInTheDocument();
  });

  it("muestra el tipo de aviso como texto, con el nodo del modo y sin botones teñidos", () => {
    const { container } = renderCard();
    expect(screen.getByText("Anticipación")).toBeInTheDocument();
    const node = container.querySelector<HTMLElement>("p > span[aria-hidden]");
    expect(node?.style.backgroundColor).toMatch(/^var\(--mode-[a-z]+-mark\)$/);
    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("style") ?? "").not.toMatch(/--mode-/);
    }
  });

  it("renderiza los botones de acción con sus labels", () => {
    renderCard();
    expect(screen.getByRole("button", { name: "Sí, bloquealo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ahora no" })).toBeInTheDocument();
  });

  it("aceptar entrega el pedido para llevarlo al chat, sin descartar", () => {
    const { onAccept, onDismiss } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Sí, bloquealo" }));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith(PROMPT);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("la acción sin pedido descarta el aviso", () => {
    const { onAccept, onDismiss } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Ahora no" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it("es accesible: tiene aria-label descriptivo en el article", () => {
    renderCard();
    expect(screen.getByRole("article")).toHaveAttribute(
      "aria-label",
      `Anticipación de Ynara: ${base.text}`,
    );
  });
});
