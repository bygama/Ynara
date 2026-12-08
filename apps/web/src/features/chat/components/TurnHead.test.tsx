import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnHead } from "./TurnHead";

/**
 * La cabecera del turno: sus tiempos (200 ms para aparecer, 500 de sostén, un
 * cambio que espera 300), los segundos a 1 Hz y el registro con el razonamiento.
 */

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("TurnHead", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dice «Pensando» recién a los 200 ms, y no es una región viva", () => {
    render(<TurnHead modeId="vida" running writing={false} reasoning={null} />);
    advance(150);
    expect(screen.queryByText("Pensando")).toBeNull();
    advance(100);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("cuenta los segundos desde el envío, enteros", () => {
    render(<TurnHead modeId="vida" running writing={false} reasoning={null} />);
    advance(900);
    expect(screen.queryByText("1 s")).toBeNull();
    advance(200);
    expect(screen.getByText("1 s")).toBeInTheDocument();
    advance(2000);
    expect(screen.getByText("3 s")).toBeInTheDocument();
  });

  it("con el primer token pasa a «Escribiendo»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running writing={false} reasoning={null} />,
    );
    advance(600);
    rerender(<TurnHead modeId="vida" running writing reasoning={null} />);
    advance(250);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
    advance(100);
    expect(screen.getByText("Escribiendo")).toBeInTheDocument();
  });

  it("sin razonamiento, al terminar sostiene sus palabras 500 ms y cierra la línea", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running writing={false} reasoning={null} />,
    );
    advance(300);
    rerender(<TurnHead modeId="vida" running={false} writing reasoning={null} />);
    expect(screen.getByText("Pensando").closest('[aria-hidden="true"]')).toBeNull();
    advance(500);
    // La línea cerrada sigue dibujando su verbo mientras se funde, fuera del árbol accesible.
    expect(screen.getByText("Pensando").closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("con razonamiento, al terminar es el registro «Pensó N s» que lo despliega", async () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running writing={false} reasoning="miro la agenda" />,
    );
    advance(2400);
    rerender(<TurnHead modeId="vida" running writing reasoning="miro la agenda" />);
    rerender(<TurnHead modeId="vida" running={false} writing reasoning="miro la agenda" />);
    vi.useRealTimers();
    const toggle = screen.getByRole("button", { name: "Pensó 2,4 s" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(region).toHaveAttribute("aria-hidden", "true");
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).toHaveAttribute("aria-hidden", "false");
    expect(region).toHaveTextContent("miro la agenda");
  });

  it("una respuesta del historial sin razonamiento no tiene cabecera", () => {
    const { container } = render(
      <TurnHead modeId="vida" running={false} writing reasoning={null} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
