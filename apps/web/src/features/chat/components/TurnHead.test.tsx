import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnHead } from "./TurnHead";

const THINKING = { kind: "thinking" } as const;
const WRITING = { kind: "writing" } as const;
const AGENDA = { kind: "step", tool: "calendar.create_event", at: 0 } as const;

/**
 * La cabecera del turno: sus tiempos (200 ms para aparecer, un cambio que
 * espera 300), sin reloj en vivo, y el registro «Pensó N s» que queda en su lugar.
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

  it("mientras el turno sigue no hay reloj: solo el verbo", () => {
    render(<TurnHead modeId="vida" running activity={THINKING} reasoning={null} />);
    advance(3100);
    expect(screen.getByTestId("turn-head")).toHaveTextContent(/^Pensando$/);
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

  it("sin razonamiento ni pasos, al terminar la línea queda en su lugar y dice «Pensó N s»", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning={null} />,
    );
    advance(1500);
    rerender(
      <TurnHead modeId="vida" running={false} activity={WRITING} reasoning={null} workMs={1500} />,
    );
    advance(1000);
    // No se cierra (la respuesta no sube) ni es un botón: no hay nada que desplegar.
    const record = screen.getByText("Pensó 1,5 s");
    expect(record.closest('[aria-hidden="true"]')).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("una respuesta directa (menos de 200 ms, sin pasos) no deja registro", () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={WRITING} reasoning={null} />,
    );
    rerender(
      <TurnHead modeId="vida" running={false} activity={WRITING} reasoning={null} workMs={120} />,
    );
    expect(screen.getByTestId("turn-head")).toHaveTextContent(/^$/);
  });

  it("con razonamiento, al terminar es el registro «Pensó N s» que lo despliega", async () => {
    const { rerender } = render(
      <TurnHead modeId="vida" running activity={THINKING} reasoning="miro la agenda" />,
    );
    rerender(
      <TurnHead
        modeId="vida"
        running={false}
        activity={WRITING}
        reasoning="miro la agenda"
        workMs={2400}
      />,
    );
    vi.useRealTimers();
    const toggle = screen.getByRole("button", { name: "Pensó 2,4 s" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    // Plegado, fuera del layout: abrir no desliza la respuesta, la baja de una vez.
    expect(region).toHaveAttribute("hidden");
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).not.toHaveAttribute("hidden");
    expect(region).toHaveTextContent("miro la agenda");
  });

  it("con pasos, el registro dice lo que hizo y los despliega aunque el razonamiento esté apagado", async () => {
    const steps = [
      { tool: "calendar.list_events", status: "done" },
      { tool: "calendar.create_event", status: "done" },
      { tool: "reminder.set", status: "error" },
    ] as const;
    // Del historial (sin vivo): sale de lo guardado, igual que al terminar en vivo.
    render(
      <TurnHead
        modeId="vida"
        running={false}
        activity={WRITING}
        reasoning={null}
        steps={[...steps]}
        workMs={2400}
      />,
    );
    vi.useRealTimers();
    const toggle = screen.getByRole("button", {
      name: "Pensó 2,4 s · Agendó 1 · 1 falló",
    });
    await userEvent.setup().click(toggle);
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(region).toHaveTextContent("Miró tu agenda");
    expect(region).toHaveTextContent("Agendó un evento");
    expect(region).toHaveTextContent("No pudo programar el recordatorio");
  });

  it("en una respuesta que falló no cuenta lo que hizo, pero lo despliega", async () => {
    render(
      <TurnHead
        modeId="vida"
        running={false}
        activity={WRITING}
        reasoning={null}
        steps={[
          { tool: "calendar.create_event", status: "done" },
          { tool: "calendar.create_event", status: "running" },
        ]}
        workMs={2400}
        failed
      />,
    );
    vi.useRealTimers();
    const toggle = screen.getByRole("button", { name: "Pensó 2,4 s" });
    await userEvent.setup().click(toggle);
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(region).toHaveTextContent("Agendó un evento");
    expect(region).toHaveTextContent("Agendó un evento, sin confirmar");
  });

  it("una respuesta del historial sin razonamiento no tiene cabecera", () => {
    const { container } = render(
      <TurnHead modeId="vida" running={false} activity={WRITING} reasoning={null} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
