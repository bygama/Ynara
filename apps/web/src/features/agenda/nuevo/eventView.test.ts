import type { AgendaEvent } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DayEvent, toDayEvents } from "./day";
import {
  aroundEvent,
  canSkip,
  clashAt,
  describeEvent,
  eventCountdown,
  eventLength,
  eventRepeats,
  eventsNear,
  eventWhen,
  firstDate,
  firstOfRule,
  freeLabel,
  isOnlyDate,
  nextDates,
  skipLine,
} from "./eventView";

const expand = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/features/agenda/expand", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ynara/core/features/agenda/expand")>();
  expand.mockImplementation(real.expand);
  return { ...real, expand };
});
beforeEach(() => {
  expand.mockClear();
});

// Lunes 14 de diciembre de 2026, 12:00.
const NOW = new Date(2026, 11, 14, 12, 0);

function ev(d: number, h: number, m: number, mins: number, over: Partial<AgendaEvent> = {}) {
  const master: AgendaEvent = {
    id: `${d}-${h}-${m}-${over.title ?? ""}`,
    title: "Evento",
    start_at: new Date(2026, 11, d, h, m).toISOString(),
    duration_min: mins,
    mode: null,
    status: "confirmed",
    location: null,
    ...over,
  };
  const recurring = Boolean(master.recurrence?.length);
  return toDayEvents([{ master, start_at: master.start_at, recurring }])[0] as DayEvent;
}
const DAY = 24 * 60;

describe("cuándo es, cuánto dura y cuánto falta", () => {
  it("un evento con hora", () => {
    const e = ev(15, 16, 0, 45);
    expect(eventWhen(e, NOW)).toBe("Mañana, 16:00 a 16:45");
    expect(eventLength(e)).toBe("45 min");
    // «Mañana» ya está dicho: no se repite.
    expect(eventCountdown(e, NOW)).toBeNull();
  });

  it("de días enteros", () => {
    expect(eventWhen(ev(14, 0, 0, DAY, { all_day: true }), NOW)).toBe("Hoy, todo el día");
    expect(eventLength(ev(14, 0, 0, DAY, { all_day: true }))).toBeNull();
    const trip = ev(18, 0, 0, 3 * DAY, { all_day: true });
    expect(eventWhen(trip, NOW)).toBe("Del viernes al domingo, todo el día");
    expect(eventLength(trip)).toBe("3 días");
  });

  it("cuánto falta, en curso y ya pasado", () => {
    expect(eventCountdown(ev(14, 12, 45, 30), NOW)).toBe("en 45 min");
    expect(eventCountdown(ev(14, 11, 30, 60), NOW)).toBe("Ahora");
    expect(eventCountdown(ev(14, 9, 0, 60), NOW)).toBe("Ya pasó");
    expect(eventCountdown(ev(17, 9, 0, 60), NOW)).toBe("en 3 días");
  });
});

describe("lo que hay alrededor", () => {
  const e = ev(15, 16, 0, 60);

  it("el de antes, el de después y los ratos libres", () => {
    const a = ev(15, 9, 0, 60);
    const b = ev(15, 10, 0, 60);
    const c = ev(15, 17, 15, 60);
    const got = aroundEvent([a, b, e, c], e);
    expect(got.before?.key).toBe(b.key);
    expect(got.freeBefore).toBe(5 * 60);
    expect(got.after?.key).toBe(c.key);
    // Quince minutos no son un rato libre.
    expect(got.freeAfter).toBe(0);
    expect(got.clash).toBeNull();
  });

  it("con quién se pisa, y ese rato no cuenta como libre", () => {
    const before = ev(15, 12, 0, 60);
    const long = ev(15, 13, 30, 165);
    const got = aroundEvent([before, long, e], e);
    expect(got.clash).toEqual({ event: long, minutes: 15 });
    expect(got.freeBefore).toBe(0);
  });

  it("lo que cruza la medianoche también se pisa", () => {
    const shift = ev(15, 23, 0, 180);
    const flight = ev(16, 1, 0, 60);
    const [from, to] = [new Date(2026, 11, 14), new Date(2026, 11, 21)];
    const all = [shift, flight, ev(17, 9, 0, 60)];
    expect(eventsNear(all, flight, from, to)).toEqual([shift, flight]);
    expect(aroundEvent(eventsNear(all, flight, from, to) ?? [], flight).clash).toEqual({
      event: shift,
      minutes: 60,
    });
    expect(aroundEvent(eventsNear(all, shift, from, to) ?? [], shift).clash?.event).toBe(flight);
    // En el borde de lo que se trajo no se sabe qué más hay.
    expect(eventsNear(all, shift, from, new Date(2026, 11, 16))).toBeNull();
  });

  it("lo de días enteros no ocupa horas", () => {
    const got = aroundEvent([ev(15, 0, 0, DAY, { all_day: true }), e], e);
    expect(got).toMatchObject({ before: null, after: null, clash: null });
  });

  it("dice el rato libre", () => {
    expect(freeLabel(60)).toBe("1 h libre");
    expect(freeLabel(300)).toBe("5 h libres");
  });
});

describe("cada cuánto se repite", () => {
  const tz = "America/Argentina/Buenos_Aires";
  const series = (recurrence: string[]) => ev(16, 9, 0, 60, { recurrence, time_zone: tz });

  it("la regla en palabras, con su final", () => {
    expect(eventRepeats(ev(16, 9, 0, 60), NOW)).toBeNull();
    expect(eventRepeats(series(["RRULE:FREQ=WEEKLY;BYDAY=WE"]), NOW)).toBe("Los miércoles");
    expect(eventRepeats(series(["RRULE:FREQ=DAILY;UNTIL=20270303"]), NOW)).toBe(
      "Todos los días, hasta el 3 de marzo de 2027",
    );
    // Lo que no tiene una forma corta no se inventa.
    expect(eventRepeats(series(["RDATE:20261220T090000Z"]), NOW)).toBe("Se repite");
  });

  it("guardada en otra zona: las fechas son las de acá, y no nombra otro día", () => {
    const madrid = ev(20, 0, 0, DAY, {
      all_day: true,
      start_at: "2026-12-20T00:00:00+01:00",
      time_zone: "Europe/Madrid",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=SU"],
    });
    expect(madrid.start.getDay()).toBe(0);
    expect(nextDates(madrid, NOW, 2).map((d) => d.getDate())).toEqual([20, 27]);
    expect(eventRepeats(madrid, NOW)).toBe("Los domingos");
    // Martes 22:30 en Nueva York es miércoles en Buenos Aires.
    const ny = ev(16, 0, 30, 60, {
      time_zone: "America/New_York",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
    });
    expect(eventRepeats(ny, NOW)).toBe("Se repite");
    // Si allá es el mismo día, lo nombra.
    const morning = ev(16, 9, 0, 60, {
      time_zone: "America/New_York",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
    });
    expect(eventRepeats(morning, NOW)).toBe("Los miércoles");
    // Aunque el día de acá también esté en la regla: allá son otros.
    const weekdays = ev(16, 0, 30, 60, {
      time_zone: "America/New_York",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    });
    expect(eventRepeats(weekdays, NOW)).toBe("Se repite");
  });

  it("las próximas fechas, sin las sacadas; con la regla mal escrita, solo la primera", () => {
    // El miércoles 23 a la misma hora, en la zona en que corra el test.
    const skipped = new Date(2026, 11, 23, 9, 0).toISOString().replace(/[-:]|\.\d+/g, "");
    const e = series(["RRULE:FREQ=WEEKLY;BYDAY=WE", `EXDATE:${skipped}`]);
    expect(nextDates(e, NOW, 2).map((d) => d.getDate())).toEqual([16, 30]);
    expect(nextDates(series(["RRULE:FREQ=NUNCA"]), NOW).map((d) => d.getDate())).toEqual([16]);
    expect(nextDates(ev(16, 9, 0, 60), NOW)).toEqual([]);
  });
});

describe("sacar una fecha de una serie", () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const weekly = (over: Partial<AgendaEvent> = {}) =>
    ev(16, 9, 0, 60, { time_zone: tz, recurrence: ["RRULE:FREQ=WEEKLY"], ...over });

  it("con hora va el instante; de día completo, el día", () => {
    const e = weekly();
    expect(skipLine(e)).toBe(`EXDATE:${e.start.toISOString().replace(/[-:]|\.\d+/g, "")}`);
    expect(
      skipLine(weekly({ start_at: new Date(2026, 11, 16).toISOString(), all_day: true })),
    ).toBe("EXDATE;VALUE=DATE:20261216");
  });

  it("se ofrece solo si de verdad la saca", () => {
    expect(canSkip(weekly())).toBe(true);
    expect(canSkip(weekly({ recurrence: ["RRULE:FREQ=NUNCA"] }))).toBe(false);
    expect(canSkip(ev(16, 9, 0, 60))).toBe(false);
  });
});

describe("la única fecha que queda", () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const series = (...recurrence: string[]) => ev(16, 16, 0, 45, { time_zone: zone, recurrence });

  it("solo si la regla termina y no hay fechas sumadas", () => {
    expect(isOnlyDate(series("RRULE:FREQ=WEEKLY;UNTIL=20261220"))).toBe(true);
    expect(isOnlyDate(series("RRULE:FREQ=WEEKLY;COUNT=1"))).toBe(true);
    expect(isOnlyDate(series("RRULE:FREQ=WEEKLY;COUNT=2"))).toBe(false);
    expect(isOnlyDate(series("RRULE:FREQ=WEEKLY;COUNT=1", "RDATE:20270106T190000Z"))).toBe(false);
  });

  it("sin final nunca lo es, aunque la próxima quede a más de ocho años", () => {
    // El 29 de febrero, cada doce años.
    const leap = ev(16, 16, 0, 45, {
      start_at: new Date(2028, 1, 29, 16, 0).toISOString(),
      time_zone: zone,
      recurrence: ["RRULE:FREQ=YEARLY;INTERVAL=12;BYMONTH=2;BYMONTHDAY=29"],
    });
    expect(isOnlyDate(leap)).toBe(false);
  });

  it("la primera fecha de algo semanal se busca en unos días, no en un año", () => {
    expect(firstDate(series("RRULE:FREQ=WEEKLY").master)).not.toBeNull();
    const days = expand.mock.calls.map(
      ([, { from, to }]) => (Date.parse(to) - Date.parse(from)) / (DAY * 60_000),
    );
    expect(Math.max(...days)).toBeLessThan(10);
  });
});

describe("al crear o mover", () => {
  it("con qué se pisa y cuánto", () => {
    const list = [ev(15, 16, 0, 60, { title: "Clase" }), ev(15, 0, 0, DAY, { all_day: true })];
    const clash = clashAt(list, new Date(2026, 11, 15, 16, 30), new Date(2026, 11, 15, 17, 30));
    expect(clash).toMatchObject({ minutes: 30, event: { title: "Clase" } });
    // Pegados no se pisan, y lo de todo el día no ocupa horas.
    expect(clashAt(list, new Date(2026, 11, 15, 17, 0), new Date(2026, 11, 15, 18, 0))).toBeNull();
  });

  it("«los lunes» desde un miércoles arranca el lunes", () => {
    const wed = new Date(2026, 11, 16, 9, 0);
    expect(firstOfRule("RRULE:FREQ=WEEKLY;BYDAY=MO", wed, false)).toEqual(
      new Date(2026, 11, 21, 9, 0),
    );
    expect(firstOfRule("RRULE:FREQ=DAILY", wed, false)).toEqual(wed);
  });

  it("si «hasta» queda antes de empezar no hay primera fecha", () => {
    const wed = new Date(2026, 11, 16, 9, 0);
    expect(firstOfRule("RRULE:FREQ=DAILY;UNTIL=20261214", wed, false)).toBeNull();
    // Ese mismo día, sí.
    expect(firstOfRule("RRULE:FREQ=DAILY;UNTIL=20261216", wed, false)).toEqual(wed);
  });
});

describe("la descripción que comparten todas las vistas", () => {
  it("la hora, lo de abajo y si ya pasó o está en curso", () => {
    expect(describeEvent(ev(14, 11, 30, 60, { location: "Aula 3" }), NOW)).toMatchObject({
      hour: "11:30",
      detail: "Aula 3",
      live: true,
      past: false,
      google: false,
    });
    expect(describeEvent(ev(14, 9, 0, 60), NOW)).toMatchObject({ past: true, live: false });
    expect(describeEvent(ev(14, 0, 0, DAY, { all_day: true }), NOW)).toMatchObject({
      whole: true,
      hour: "Todo el día",
      live: false,
    });
  });

  it("el color es el del modo; sin modo, ninguno", () => {
    expect(describeEvent(ev(14, 9, 0, 60, { mode: "vida" }), NOW).style).toMatchObject({
      "--c": "var(--m-vida)",
      "--t": "var(--tint-vida)",
    });
    expect(describeEvent(ev(14, 9, 0, 60), NOW).style).toEqual({});
  });
});
