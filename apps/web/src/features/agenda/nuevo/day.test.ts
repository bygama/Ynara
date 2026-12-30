import type { AgendaEvent, ReminderOut } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  type DayEvent,
  daysAhead,
  firstGap,
  isSpanning,
  lastDay,
  longestFree,
  modeCounts,
  nextFree,
  nowLine,
  onDay,
  postponeOptions,
  reminderSlot,
  repeatsOn,
  spanLabel,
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
    const list = toDayReminders(
      [
        { id: "1", text: "Llamar", remind_at: now.toISOString(), status: "sent" },
        { id: "2", text: "Regar", remind_at: now.toISOString(), status: "done" },
        { id: "3", text: "Nada", remind_at: now.toISOString(), status: "cancelled" },
      ],
      now,
    );
    expect(list.map((r) => [r.id, r.done])).toEqual([
      ["1", false],
      ["2", true],
    ]);
  });

  describe("recordatorios que se repiten", () => {
    const iso = (d: number, h = 9) => new Date(2026, 11, d, h).toISOString();
    const daily = {
      id: "s",
      text: "Pastilla",
      remind_at: iso(14),
      status: "pending" as const,
      recurrence: "RRULE:FREQ=DAILY",
      series_id: null,
    };
    const today = { ...daily, id: "d", remind_at: iso(13), recurrence: null, series_id: "s" };

    it("el día de hoy y la serie dicen cada cuánto; la de mañana todavía no se toca", () => {
      const list = toDayReminders([{ ...today, status: "sent" }, daily], now);
      expect(list.map((r) => [r.id, r.repeats, r.ahead ?? false])).toEqual([
        ["d", "todos los días", false],
        ["s", "todos los días", true],
      ]);
      // Hecho antes de hora y la serie movida a esa misma hora: una sola fila, la que avisa.
      const back = [
        { ...today, status: "done" as const },
        { ...daily, remind_at: iso(13) },
      ];
      expect(toDayReminders(back, now).map((r) => r.id)).toEqual(["s"]);
      // La serie que toca hoy sí se da por hecha.
      expect(toDayReminders([{ ...daily, remind_at: iso(13) }], now)[0]?.ahead).toBeUndefined();
    });

    it("los días de después salen de la regla, sin repetir el que ya está en la lista", () => {
      const on = (d: number, rows = [daily]) => repeatsOn(rows, new Date(2026, 11, d));
      expect(on(13)).toEqual([]);
      expect(on(14)).toEqual([]);
      expect(on(20).map((r) => [r.at.getTime(), r.ahead])).toEqual([
        [new Date(2026, 11, 20, 9).getTime(), true],
      ]);
      expect(on(20, [{ ...daily, recurrence: "RRULE:FREQ=WEEKLY" }])).toEqual([]);
      expect(on(21, [{ ...daily, recurrence: "RRULE:FREQ=WEEKLY" }])).toHaveLength(1);
      expect(on(20, [{ ...daily, recurrence: "no es una regla" }])).toEqual([]);
      // `UNTIL` con la fecha sola incluye ese día.
      const until = [{ ...daily, recurrence: "RRULE:FREQ=DAILY;UNTIL=20261220" }];
      expect(on(20, until)).toHaveLength(1);
      expect(on(21, until)).toEqual([]);
    });
  });

  describe("a cuándo se pospone", () => {
    const row = {
      id: "r",
      text: "Pastilla",
      status: "sent" as const,
      recurrence: null,
      series_id: null,
    };
    const options = (items: ReminderOut[]) => {
      const [r] = toDayReminders(items, now);
      if (!r) throw new Error("sin fila");
      return postponeOptions(r, items, now).map((o) => [o.label, o.at.getTime()]);
    };
    const t = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

    it("si ya sonó, desde ahora; mañana, a la misma hora", () => {
      expect(options([{ ...row, remind_at: t(13, 9, 30).toISOString() }])).toEqual([
        ["En 10 minutos", t(13, 10, 10).getTime()],
        ["En 1 hora", t(13, 11).getTime()],
        ["Mañana", t(14, 9, 30).getTime()],
      ]);
      // De ayer: mañana sigue siendo mañana, no hoy.
      expect(options([{ ...row, remind_at: t(12, 9).toISOString() }])[2]).toEqual([
        "Mañana",
        t(14, 9).getTime(),
      ]);
    });

    it("si falta, desde su hora: nunca lo adelanta", () => {
      expect(
        options([{ ...row, status: "pending", remind_at: t(16, 23, 30).toISOString() }]),
      ).toEqual([
        ["10 minutos más tarde", t(16, 23, 40).getTime()],
        ["1 hora más tarde", t(17, 0, 30).getTime()],
        ["El jueves", t(17, 23, 30).getTime()],
      ]);
    });

    it("no ofrece el día en que ya le toca repetirse", () => {
      const weekly = { ...row, status: "pending" as const, recurrence: "RRULE:FREQ=WEEKLY" };
      const daily = { ...weekly, recurrence: "RRULE:FREQ=DAILY" };
      const at = t(13, 18).toISOString();
      expect(options([{ ...daily, remind_at: at }])).toHaveLength(2);
      expect(options([{ ...weekly, remind_at: at }])).toHaveLength(3);
      // Ya sonó hoy: la fila del día, y la serie en mañana.
      const today = { ...row, id: "d", series_id: "r", remind_at: t(13, 9).toISOString() };
      expect(options([today, { ...daily, remind_at: t(14, 9).toISOString() }])).toHaveLength(2);
    });

    it("nada si ya está hecho o es de otro día de la serie", () => {
      expect(options([{ ...row, status: "done", remind_at: t(13, 9).toISOString() }])).toEqual([]);
      const ahead = { ...row, status: "pending" as const, recurrence: "RRULE:FREQ=DAILY" };
      expect(options([{ ...ahead, remind_at: t(14, 9).toISOString() }])).toEqual([]);
    });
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

describe("lo de días enteros", () => {
  // Las 00:00 locales del 13: así se guarda un día completo sin huso de calendario.
  const allDay = (id: string, days: number, extra: Partial<AgendaEvent> = {}) =>
    ev(id, 0, 0, days * 24 * 60, { all_day: true, ...extra });

  it("un día completo va de las 00:00 de su día a las 00:00 del siguiente al último", () => {
    const [feriado] = day([allDay("feriado", 1)]);
    expect(feriado?.allDay).toBe(true);
    expect(feriado?.start).toEqual(new Date(2026, 11, 13));
    expect(feriado?.end).toEqual(new Date(2026, 11, 14));
    expect(feriado && spanLabel(feriado)).toBe("Todo el día");
    const [viaje] = day([allDay("viaje", 3)]);
    expect(viaje && lastDay(viaje)).toEqual(new Date(2026, 11, 15));
    expect(viaje && spanLabel(viaje)).toBe("Del 13 al 15 de diciembre");
  });

  it("la fecha es la del huso de su calendario, no la del instante leído acá", () => {
    // Las 00:00 del 14 en Tokio son, en cualquier huso de América, todavía el 13.
    const tokyo = {
      master: {
        id: "t",
        title: "t",
        start_at: "2026-12-13T15:00:00Z",
        duration_min: 24 * 60,
        all_day: true,
        time_zone: "Asia/Tokyo",
        mode: null,
        status: "confirmed",
        location: null,
      } satisfies AgendaEvent,
      start_at: "2026-12-13T15:00:00Z",
      recurring: false,
    };
    expect(day([tokyo])[0]?.start).toEqual(new Date(2026, 11, 14));
  });

  it("24 h o más con hora también ocupa días enteros", () => {
    const [congreso, clase] = day([ev("congreso", 9, 0, 26 * 60), ev("clase", 11, 0, 90)]);
    expect(congreso && isSpanning(congreso)).toBe(true);
    expect(clase && isSpanning(clase)).toBe(false);
  });

  it("está en cada día que toca, primero; no cuenta para el ahora ni para los huecos", () => {
    const list = day([ev("clase", 18, 0, 60), allDay("viaje", 3)]);
    const tomorrow = new Date(2026, 11, 14);
    expect(onDay(list, tomorrow).map((e) => e.id)).toEqual(["viaje"]);
    expect(onDay(list, now).map((e) => e.id)).toEqual(["viaje", "clase"]);
    expect(onDay(list, new Date(2026, 11, 16))).toEqual([]);
    expect(nowLine(list, now)).toBe("Tenés libre hasta las 18.");
    expect(upcoming(list, now).map((e) => e.id)).toEqual(["clase"]);
    expect(firstGap(list, now, 60)).toEqual(new Date(2026, 11, 13, 10, 30));
  });

  it("la pila no repite un evento de varios días; una serie diaria cuenta cada día", () => {
    const from = new Date(2026, 11, 13);
    const iso = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
    const gym = ev("gym", 18, 0, 60);
    const list = day([
      allDay("viaje", 2),
      { ...gym, recurring: true },
      { ...gym, start_at: iso(14, 18), recurring: true },
      ev("dentista", 9, 0, 30, { start_at: iso(15, 9) }),
      { ...gym, start_at: iso(16, 18), recurring: true },
    ]);
    const days = (skip: boolean) =>
      daysAhead(list, from, 7, 3, skip).map(({ at, list: l }) => [at, l.map((e) => e.id)]);
    // «Lo que viene»: cada día con lo suyo, el viaje en los dos.
    expect(days(false)).toEqual([
      [0, ["viaje", "gym"]],
      [1, ["viaje", "gym"]],
      [2, ["dentista"]],
    ]);
    // La pila: el domingo 14 lleva solo lo nuevo (el gym de ese día, otra ocurrencia).
    expect(days(true)).toEqual([
      [0, ["viaje", "gym"]],
      [1, ["gym"]],
      [2, ["dentista"]],
    ]);
    // Si del día no queda nada nuevo, no entra: sigue buscando hasta llenar la pila.
    const trip = day([allDay("viaje", 2), ev("dentista", 9, 0, 30, { start_at: iso(15, 9) })]);
    expect(daysAhead(trip, from, 7, 3, true).map(({ at }) => at)).toEqual([0, 2]);
  });
});

describe("el próximo rato libre para mover algo que se pisa", () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

  it("ese día, después de lo que ocupa; nunca antes de ahora", () => {
    const list = day([ev("a", 11, 0, 60), ev("b", 12, 0, 60)]);
    expect(nextFree(list, at(13, 11), 60, now)).toEqual(at(13, 13));
    expect(nextFree([], at(13, 8), 60, now)).toEqual(at(13, 10));
  });

  it("sin lugar hasta las 22, a la mañana siguiente; sin nada en tres días, no ofrece", () => {
    expect(nextFree([], at(13, 21, 30), 60, now)).toEqual(at(14, 8));
    expect(nextFree([], at(13, 11), 15 * 60, now)).toBeNull();
  });
});

describe("recordatorios en la semana y el mes", () => {
  const daily: ReminderOut = {
    id: "r1",
    text: "Tomar la pastilla",
    remind_at: new Date(2026, 11, 13, 23, 45).toISOString(),
    status: "pending",
    recurrence: "RRULE:FREQ=DAILY",
  };

  it("todas las fechas del rango, sin repetir la próxima", () => {
    const days = repeatsOn([daily], new Date(2026, 11, 12), 5).map((r) => r.at.getDate());
    expect(days).toEqual([14, 15, 16]);
  });

  it("su lugar en la grilla no pasa a otro día", () => {
    const [r] = toDayReminders([daily], now);
    if (!r) throw new Error("sin recordatorio");
    const slot = reminderSlot(r);
    expect(slot.start).toEqual(r.at);
    expect(onDay([slot], new Date(2026, 11, 14))).toEqual([]);
  });
});
