import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AgendaEvent } from "../api";
import { ListView } from "./ListView";

// Fechas con el constructor local: no dependen de la zona horaria de quien corre
// la prueba. «Ahora» es el jueves 7 de mayo de 2026; esa semana va del lunes 4
// al domingo 10.
const NOW = new Date(2026, 4, 7, 10, 0);

let nextId = 1;
function event(title: string, day: number, hour: number): AgendaEvent {
  const id = String(nextId++).padStart(12, "0");
  return {
    id: `0193d001-0000-4000-8000-${id}`,
    title,
    start_at: new Date(2026, 4, day, hour, 0).toISOString(),
    duration_min: 60,
    mode: "estudio",
    status: "confirmed",
    location: null,
  };
}

function renderList(events: AgendaEvent[], now: Date = NOW) {
  render(<ListView events={events} now={now} onEventClick={() => {}} />);
}

/** Los títulos de un grupo de la lista, en el orden en que se ven. */
function titlesIn(group: string): string[] {
  const list = screen.getByRole("list", { name: group });
  return within(list)
    .getAllByRole("button")
    .map((row) => row.getAttribute("aria-label") ?? "");
}

describe("ListView", () => {
  it("lo que cae después de esta semana aparece en «Más adelante», en orden", () => {
    renderList([
      event("Final de Sistemas", 20, 9),
      event("Entrega del TP", 12, 15),
      event("Clase de hoy", 7, 18),
    ]);

    expect(titlesIn("Hoy")).toEqual(["Editar Clase de hoy"]);
    expect(titlesIn("Más adelante")).toEqual(["Editar Entrega del TP", "Editar Final de Sistemas"]);
  });

  it("el domingo todavía es «Esta semana» y el lunes que viene ya es «Más adelante»", () => {
    renderList([event("Asado del domingo", 10, 21), event("Reunión del lunes", 11, 9)]);

    expect(titlesIn("Esta semana")).toEqual(["Editar Asado del domingo"]);
    expect(titlesIn("Más adelante")).toEqual(["Editar Reunión del lunes"]);
  });

  it("un domingo, lo del lunes va en «Mañana» y no se repite en «Más adelante»", () => {
    // El domingo 10, el lunes 11 es mañana y también el arranque de la semana que
    // viene: la reunión salía dos veces.
    const domingo = new Date(2026, 4, 10, 10, 0);
    renderList([event("Reunión del lunes", 11, 9), event("Entrega del TP", 12, 15)], domingo);

    expect(titlesIn("Mañana")).toEqual(["Editar Reunión del lunes"]);
    expect(titlesIn("Más adelante")).toEqual(["Editar Entrega del TP"]);
  });

  it("en «Más adelante» cada evento dice su fecha con el mes", () => {
    renderList([event("Entrega del TP", 12, 15)]);

    const list = screen.getByRole("list", { name: "Más adelante" });
    expect(within(list).getByText("Mar 12 de mayo")).toBeInTheDocument();
  });

  it("si no hay nada esta semana ni después, lo dice", () => {
    // Antes decía «Nada en la semana», de cuando la lista terminaba el domingo.
    renderList([event("Parcial de la semana pasada", 1, 9)]);

    expect(screen.getByText("Nada agendado")).toBeInTheDocument();
    expect(screen.getByText("No tenés nada esta semana ni más adelante.")).toBeInTheDocument();
  });

  it("lo que ya pasó antes de esta semana no se lista", () => {
    renderList([event("Parcial de la semana pasada", 1, 9), event("Entrega del TP", 12, 15)]);

    expect(screen.queryByText("Parcial de la semana pasada")).not.toBeInTheDocument();
    expect(titlesIn("Más adelante")).toEqual(["Editar Entrega del TP"]);
  });
});
