import type { AgendaEvent } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  type DayEvent,
  firstGap,
  longestFree,
  modeCounts,
  nowLine,
  toDayEvents,
  toDayReminders,
  upcoming,
} from "./day";

const now = new Date(2026, 11, 13, 10, 0);

function ev(id: string, h: number, m: number, dur: number, extra: Partial<AgendaEvent> = {}) {
  const master: AgendaEvent = {
    id,
    title: id,
    start_at: new Date(2026, 11, 13, h, m).toISOString(),
    duration_min: dur,
    mode: "productividad",
    status: "confirmed",
    location: null,
    ...extra,
  };
  return { master, start_at: master.start_at, recurring: false };
}

const day = (list: ReturnType<typeof ev>[]): DayEvent[] => toDayEvents(list);

describe("el día del hilo", () => {
  it("saca los cancelados y ordena; la clave distingue instancias de una serie", () => {
    const list = day([
      ev("b", 15, 0, 60),
      ev("a", 9, 0, 30),
      ev("x", 11, 0, 30, { status: "cancelled" }),
    ]);
    expect(list.map((e) => e.id)).toEqual(["a", "b"]);
    expect(list[0]?.key).not.toBe(list[1]?.key);
  });

  it("recordatorios: sin los cancelados; `sent` no cuenta como hecho", () => {
    const list = toDayReminders([
      { id: "1", text: "Llamar", remind_at: now.toISOString(), status: "sent" },
      { id: "2", text: "Regar", remind_at: now.toISOString(), status: "done" },
      { id: "3", text: "Nada", remind_at: now.toISOString(), status: "cancelled" },
    ]);
    expect(list.map((r) => [r.id, r.done])).toEqual([
      ["1", false],
      ["2", true],
    ]);
  });

  it("la frase del ahora: en curso, libre hasta, todo pasó o nada", () => {
    expect(nowLine(day([ev("Clase", 9, 30, 60)]), now)).toBe("Estás en Clase hasta las 10:30.");
    expect(nowLine(day([ev("Gym", 18, 0, 60)]), now)).toBe("Tenés libre hasta las 18.");
    expect(nowLine(day([ev("Café", 8, 0, 30)]), now)).toBe("Ya pasó todo lo de hoy.");
    expect(nowLine([], now)).toBe("Hoy no tenés nada agendado.");
  });

  it("lo próximo: desde ahora y en las próximas dos semanas", () => {
    const list = day([ev("antes", 8, 0, 30), ev("después", 12, 0, 30)]);
    expect(upcoming(list, now).map((e) => e.id)).toEqual(["después"]);
  });

  it("el primer hueco de hoy, con aire desde ahora y sin pisar nada", () => {
    // Ahora 10:00 → arranca 10:30; 10:30–11:30 está ocupado.
    const gap = firstGap(day([ev("Reunión", 10, 30, 60)]), now, 60);
    expect(gap).toEqual(new Date(2026, 11, 13, 11, 30));
    expect(firstGap(day([ev("Todo el día", 10, 0, 11 * 60)]), now, 60)).toBeNull();
  });

  it("el rato libre más largo, entre las 8 y las 22 (hoy desde ahora)", () => {
    const list = day([ev("a", 11, 0, 60), ev("b", 13, 0, 60)]);
    expect(longestFree(list, now, now)).toEqual([
      new Date(2026, 11, 13, 14, 0),
      new Date(2026, 11, 13, 22, 0),
    ]);
  });

  it("de qué está hecho el día: por modo, de más a menos", () => {
    const list = day([
      ev("a", 9, 0, 30, { mode: "estudio" }),
      ev("b", 11, 0, 30, { mode: "estudio" }),
      ev("c", 15, 0, 30, { mode: null }),
    ]);
    expect(modeCounts(list)).toEqual([
      ["estudio", 2],
      [null, 1],
    ]);
  });
});
