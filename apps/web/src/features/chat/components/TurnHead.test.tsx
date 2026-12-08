import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnHead } from "./TurnHead";

const THINKING = { kind: "thinking" } as const;
const WRITING = { kind: "writing" } as const;
const AGENDA = { kind: "step", tool: "calendar.create_event", at: 0 } as const;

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
    render(<TurnHead modeId="vida" running activity={THINKING} reasoning={null} />);
    advance(150);
    expect(screen.queryByText("Pensando")).toBeNull();
    advance(100);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("cuenta los segundos desde el envío, enteros", () => {
    render(<TurnHead modeId="vida" running activity={THINKING} reasoning={null} />);
    advance(900);
    expect(screen.queryByText("1 s")).toBeNull();
    advance(200);
    expect(screen.getByText("1 s")).toBeInTheDocument();
    advance(2000);
    expect(screen.getByText("3 s")).toBeInTheDocument();
  });

  it("con el primer token pasa a «Escribiendo»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(600);
    rerender(<TurnHead modeId="vida" running activity={WRITING} reasoning={null} />);
    advance(250);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
    advance(100);
    expect(screen.getByText("Escribiendo")).toBeInTheDocument();
  });

  it("mientras corre una tool dice su verbo, y si no la conoce, «Pensando»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={AGENDA} reasoning={null} />,
    );
    advance(250);
    expect(screen.getByText("Agendando")).toBeInTheDocument();
    rerender(
      <TurnHead
        modeId="vida"
        running
        activity={{ kind: "step", tool: "otra.cosa", at: 0 }}
        reasoning={null}
      />,
    );
    advance(400);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
  });

  it("después de escribir vuelve al verbo de la tool y a «Pensando»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={WRITING} reasoning={null} />,
    );
    advance(250);
    expect(screen.getByText("Escribiendo")).toBeInTheDocument();
    rerender(<TurnHead modeId="vida" running activity={AGENDA} reasoning={null} />);
    advance(400);
    expect(screen.getByText("Agendando")).toBeInTheDocument();
    rerender(<TurnHead modeId="vida" running activity={{ kind: "reasoning" }} reasoning={null} />);
    advance(400);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
  });

  it("una tool terminada sostiene su verbo 700 ms desde que arrancó y vuelve a «Pensando»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(600);
    // `running` y `done` llegan juntos: la tool tardó milisegundos.
    const at = Date.now();
    rerender(
      <TurnHead
        modeId="vida"
        running
        activity={{ kind: "step", tool: "calendar.create_event", at, done: true }}
        reasoning={null}
      />,
    );
    advance(350);
    expect(screen.getByText("Agendando")).toBeInTheDocument();
    advance(300);
    expect(screen.getByText("Agendando")).toBeInTheDocument();
    advance(100); // vence el sostén: el cambio espera sus 300 ms desde acá
    advance(350);
    expect(screen.getByText("Pensando")).toBeInTheDocument();
  });

  it("los segundos no cuentan mientras escribe, y siguen donde quedaron", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(2100);
    expect(screen.getByText("2 s")).toBeInTheDocument();
    rerender(<TurnHead modeId="vida" running activity={WRITING} reasoning={null} />);
    advance(5000);
    expect(screen.getByText("Escribiendo")).toBeInTheDocument();
    expect(screen.queryByText(/\d s$/)).toBeNull();
    rerender(<TurnHead modeId="vida" running activity={AGENDA} reasoning={null} />);
    advance(1000);
    expect(screen.getByText("Agendando")).toBeInTheDocument();
    expect(screen.getByText("3 s")).toBeInTheDocument();
  });

  it("una tool que va y viene en menos de 300 ms no se ve", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(600);
    rerender(<TurnHead modeId="vida" running activity={AGENDA} reasoning={null} />);
    advance(100);
    rerender(<TurnHead modeId="vida" running activity={THINKING} reasoning={null} />);
    advance(600);
    expect(screen.queryByText("Agendando")).toBeNull();
    expect(screen.getByText("Pensando")).toBeInTheDocument();
  });

  it("«Pensó N s» suma lo que pensó y corrió tools en todo el turno, sin lo que escribió", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning="miro" />,
    );
    advance(1000);
    rerender(<TurnHead modeId="vida" running activity={WRITING} reasoning="miro" />);
    advance(3000);
    rerender(<TurnHead modeId="vida" running activity={AGENDA} reasoning="miro" />);
    advance(500);
    rerender(<TurnHead modeId="vida" running activity={THINKING} reasoning="miro" />);
    advance(700);
    rerender(<TurnHead modeId="vida" running activity={WRITING} reasoning="miro" />);
    advance(2000);
    rerender(<TurnHead modeId="vida" running={false} activity={WRITING} reasoning="miro" />);
    expect(screen.getByRole("button", { name: "Pensó 2,2 s" })).toBeInTheDocument();
  });

  it("sin razonamiento, al terminar sostiene sus palabras 500 ms y cierra la línea", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(300);
    rerender(<TurnHead modeId="vida" running={false} activity={WRITING} reasoning={null} />);
    expect(screen.getByText("Pensando").closest('[aria-hidden="true"]')).toBeNull();
    advance(500);
    // La línea cerrada sigue dibujando su verbo mientras se funde, fuera del árbol accesible.
    expect(screen.getByText("Pensando").closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("con razonamiento, al terminar es el registro «Pensó N s» que lo despliega", async () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning="miro la agenda" />,
    );
    advance(2400);
    rerender(<TurnHead modeId="vida" running activity={WRITING} reasoning="miro la agenda" />);
    rerender(
      <TurnHead modeId="vida" running={false} activity={WRITING} reasoning="miro la agenda" />,
    );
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
      <TurnHead modeId="vida" running={false} activity={WRITING} reasoning={null} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
