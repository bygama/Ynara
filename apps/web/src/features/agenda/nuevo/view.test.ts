import { describe, expect, it } from "vitest";
import {
  agendaHref,
  monthWeeks,
  parseView,
  shiftSel,
  showsToday,
  stepLabels,
  viewRange,
  viewTitle,
  viewTitleShort,
} from "./view";

// Domingo 13 de diciembre de 2026.
const today = new Date(2026, 11, 13);
const d = (m: number, day: number, y = 2026) => new Date(y, m, day);

describe("las vistas de la Agenda", () => {
  it("la vista sale de `?vista=`; cualquier otra cosa es Día", () => {
    expect(parseView("semana")).toBe("semana");
    expect(parseView("mes")).toBe("mes");
    expect(parseView(null)).toBe("dia");
    expect(parseView("lista")).toBe("dia");
  });

  it("la dirección: Día sin parámetro; la vista y el evento conviven", () => {
    expect(agendaHref("/agenda", "dia")).toBe("/agenda");
    expect(agendaHref("/agenda", "mes")).toBe("/agenda?vista=mes");
    expect(agendaHref("/agenda", "semana", "abc")).toBe("/agenda?vista=semana&evento=abc");
    expect(agendaHref("/agenda", "dia", "abc")).toBe("/agenda?evento=abc");
  });

  it("las flechas mueven una semana, o un mes en Mes (sin pasarse del último día)", () => {
    expect(shiftSel("dia", today, 1)).toEqual(d(11, 20));
    expect(shiftSel("semana", today, -1)).toEqual(d(11, 6));
    expect(shiftSel("mes", d(0, 31, 2027), 1)).toEqual(d(1, 28, 2027));
    expect(shiftSel("mes", d(11, 15), 1)).toEqual(d(0, 15, 2027));
    expect(shiftSel("mes", d(0, 10, 2027), -1)).toEqual(d(11, 10));
    expect(stepLabels("mes")).toEqual({ prev: "Mes anterior", next: "Mes siguiente" });
    expect(stepLabels("semana").next).toBe("Semana siguiente");
  });

  it("el título dice lo que se ve", () => {
    expect(viewTitle("dia", today, today)).toBe("Domingo 13");
    // La semana va de lunes a domingo: el domingo 13 es el último día de la suya.
    expect(viewTitle("semana", today, today)).toBe("7 al 13 de diciembre");
    expect(viewTitle("semana", d(11, 30), today)).toBe("28 de diciembre al 3 de enero de 2027");
    expect(viewTitle("mes", d(11, 30), today)).toBe("Diciembre 2026");
  });

  it("la semana que cruza de mes o lleva el año se ve con los meses cortos", () => {
    // Igual que el entero cuando entra: el mismo mes, este año.
    expect(viewTitleShort("semana", today, today)).toBe("7 al 13 de diciembre");
    expect(viewTitleShort("dia", today, today)).toBe("Domingo 13");
    expect(viewTitleShort("mes", d(11, 30), today)).toBe("Diciembre 2026");
    expect(viewTitleShort("semana", d(10, 30), today)).toBe("30\u00a0nov al 6\u00a0dic");
    expect(viewTitleShort("semana", d(11, 30), today)).toBe("28\u00a0dic al 3\u00a0ene 2027");
    expect(viewTitleShort("semana", d(0, 6, 2027), today)).toBe("4 al 10\u00a0ene 2027");
    expect(viewTitleShort("semana", d(8, 28), today)).toBe("28\u00a0sep al 4\u00a0oct");
  });

  it("«Hoy» se apaga cuando hoy ya está a la vista", () => {
    expect(showsToday("dia", today, today)).toBe(true);
    expect(showsToday("dia", d(11, 12), today)).toBe(false);
    expect(showsToday("semana", d(11, 7), today)).toBe(true);
    expect(showsToday("semana", d(11, 14), today)).toBe(false);
    expect(showsToday("mes", d(11, 1), today)).toBe(true);
    expect(showsToday("mes", d(0, 13, 2027), today)).toBe(false);
  });

  it("el mes trae solo las semanas que lo tocan: cuatro, cinco o seis", () => {
    const first = (weeks: Date[][]) => weeks.map((w) => w[0]?.getDate());
    // Febrero de 2027 arranca un lunes y tiene 28 días: cuatro semanas justas.
    expect(first(monthWeeks(d(1, 10, 2027)))).toEqual([1, 8, 15, 22]);
    // Diciembre de 2026: cinco, sin la del 4 al 10 de enero.
    expect(first(monthWeeks(d(11, 15)))).toEqual([30, 7, 14, 21, 28]);
    // Noviembre de 2026 arranca un domingo: seis.
    expect(monthWeeks(d(10, 15))).toHaveLength(6);
  });

  it("el rango que pide cada vista", () => {
    // Día: tres semanas desde la semana de la tira (que arranca hoy).
    expect(viewRange("dia", today, 9)).toEqual({ from: d(11, 20), days: 21 });
    // Semana: desde su lunes.
    expect(viewRange("semana", today, 0)).toEqual({ from: d(11, 7), days: 21 });
    // Mes: sus semanas (cinco en diciembre de 2026), desde el lunes de la semana del 1.
    expect(viewRange("mes", today, 0)).toEqual({ from: d(10, 30), days: 35 });
    // Mientras el día elegido siga en el mes, el rango no cambia.
    expect(viewRange("mes", today, 10)).toEqual(viewRange("mes", today, -5));
  });
});
