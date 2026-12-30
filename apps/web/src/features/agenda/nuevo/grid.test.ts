import type { AgendaEvent } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { weekDays } from "../format";
import { toDayEvents } from "./day";
import {
  blockRows,
  dayBlocks,
  firstHour,
  MONTH_ROWS,
  monthCell,
  monthRows,
  weekBars,
} from "./grid";

const at = (day: number, h = 0, m = 0) => new Date(2026, 11, day, h, m).toISOString();

function ev(id: string, start_at: string, dur: number, extra: Partial<AgendaEvent> = {}) {
  const master: AgendaEvent = {
    id,
    title: id,
    start_at,
    duration_min: dur,
    mode: "estudio",
    status: "confirmed",
    location: null,
    ...extra,
  };
  return { master, start_at, recurring: false };
}
const events = (...list: ReturnType<typeof ev>[]) => toDayEvents(list);

// La semana del lunes 14 al domingo 20 de diciembre de 2026.
const days = weekDays(new Date(2026, 11, 16));
const monday = new Date(2026, 11, 14);

describe("la grilla de la semana", () => {
  it("cada bloque en su hora; los que se pisan se reparten el ancho", () => {
    const list = events(
      ev("a", at(14, 10), 90),
      ev("b", at(14, 10, 30), 30),
      ev("c", at(14, 15), 60),
    );
    const blocks = dayBlocks(list, monday);
    expect(blocks.map((b) => [b.event.id, b.from, b.len])).toEqual([
      ["a", 10, 1.5],
      ["b", 10.5, 0.5],
      ["c", 15, 1],
    ]);
    expect(blocks[0]?.lane).toEqual({ col: 0, cols: 2 });
    expect(blocks[1]?.lane).toEqual({ col: 1, cols: 2 });
    expect(blocks[2]?.lane).toEqual({ col: 0, cols: 1 });
  });

  it("salen por hora aunque lleguen mezclados (los recordatorios vienen al final)", () => {
    const list = [
      ...events(ev("reunion", at(14, 16), 45)),
      ...events(ev("pastilla", at(14, 7), 30)),
    ];
    const blocks = dayBlocks(list, monday);
    expect(blocks.map((b) => b.event.id)).toEqual(["pastilla", "reunion"]);
  });

  it("lo que cruza la medianoche se parte: la cola cae en el día siguiente", () => {
    const list = events(ev("cumple", at(19, 21), 240));
    const sat = dayBlocks(list, new Date(2026, 11, 19));
    const sun = dayBlocks(list, new Date(2026, 11, 20));
    expect(sat.map((b) => [b.from, b.len])).toEqual([[21, 3]]);
    expect(sun.map((b) => [b.from, b.len])).toEqual([[0, 1]]);
    expect(sun[0]?.event.id).toBe("cumple");
  });

  it("lo de días enteros no va en la grilla de horas: va en la fila de arriba", () => {
    const list = events(
      ev("feriado", at(16), 24 * 60, { all_day: true }),
      ev("viaje", at(19), 3 * 24 * 60, { all_day: true, mode: "vida" }),
      ev("previo", at(11), 4 * 24 * 60, { all_day: true }),
      ev("congreso", at(15, 9), 26 * 60),
    );
    expect(dayBlocks(list, new Date(2026, 11, 16))).toEqual([]);
    const bars = weekBars(list, days);
    const byId = Object.fromEntries(bars.map((b) => [b.event.id, b]));
    // Viene de la semana anterior: arranca el lunes, recortado a la izquierda.
    expect(byId.previo).toMatchObject({ col: 0, span: 1, before: true, after: false });
    // 26 h desde el martes a las 9: toca martes y miércoles.
    expect(byId.congreso).toMatchObject({ col: 1, span: 2, before: false, after: false });
    // Del sábado al lunes siguiente: dos días en esta semana, sigue en la próxima.
    expect(byId.viaje).toMatchObject({ col: 5, span: 2, before: false, after: true });
    // El feriado del miércoles pisa al congreso: baja un renglón.
    expect(byId.feriado?.row).not.toBe(byId.congreso?.row);
    expect(byId.previo?.row).toBe(0);
  });

  it("la primera hora a la vista: las 7, o antes si algo arranca más temprano", () => {
    expect(firstHour(events(ev("a", at(15, 10), 60)), days)).toBe(7);
    expect(firstHour(events(ev("a", at(15, 5, 30), 60)), days)).toBe(5);
    expect(firstHour([], days)).toBe(7);
  });
});

describe("el texto de un bloque de la semana", () => {
  it("media hora, un renglón; tres cuartos, dos; una hora, tres", () => {
    expect(blockRows(0.25)).toBe(1);
    expect(blockRows(0.5)).toBe(1);
    expect(blockRows(0.75)).toBe(2);
    expect(blockRows(1)).toBe(3);
    expect(blockRows(1.5)).toBe(4);
  });
});

describe("la celda del mes", () => {
  it("lo de días enteros primero; con más de tres, dos y «+N más»", () => {
    const list = events(
      ev("a", at(14, 8), 60),
      ev("b", at(14, 10), 60),
      ev("todo", at(14), 24 * 60, { all_day: true }),
    );
    const three = monthCell(list, monday);
    expect(three.shown.map((e) => e.id)).toEqual(["todo", "a", "b"]);
    expect(three.more).toBe(0);
    const more = monthCell(
      events(...["a", "b", "c", "d", "e"].map((id, i) => ev(id, at(14, 8 + i), 30))),
      monday,
    );
    expect(more.shown).toHaveLength(MONTH_ROWS - 1);
    expect(more.more).toBe(3);
    expect(more.all).toHaveLength(5);
    // En una fila alta entran todos; en una de un renglón, solo «+N más».
    const five = events(...["a", "b", "c", "d", "e"].map((id, i) => ev(id, at(14, 8 + i), 30)));
    expect(monthCell(five, monday, 5).shown).toHaveLength(5);
    expect(monthCell(five, monday, 1)).toMatchObject({ shown: [], more: 5 });
  });

  it("los renglones salen del alto de la fila", () => {
    expect(monthRows(114)).toBe(3);
    expect(monthRows(140)).toBe(4);
    expect(monthRows(58)).toBe(1);
    expect(monthRows(20)).toBe(1);
  });
});
