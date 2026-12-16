import { describe, expect, it } from "vitest";
import {
  addDays,
  countdown,
  dateInZone,
  dayDiff,
  daysRange,
  formatDuration,
  formatWhen,
  isoLocal,
  longDate,
  relativeDay,
  shortHour,
  timeUntil,
  toLocalInput,
  weekdayShort,
} from "./time";

// Domingo 13 de diciembre de 2026, 10:00 locales.
const now = new Date(2026, 11, 13, 10, 0);

describe("fechas del hilo", () => {
  it("dayDiff cuenta días de calendario, no 24 h", () => {
    expect(dayDiff(new Date(2026, 11, 14, 0, 5), now)).toBe(1);
    expect(dayDiff(new Date(2026, 11, 12, 23, 59), now)).toBe(-1);
    expect(dayDiff(addDays(now, 30), now)).toBe(30);
  });

  it("relativeDay dice hoy, mañana, ayer, el día de la semana o la fecha", () => {
    expect(relativeDay(new Date(2026, 11, 13, 22), now)).toBe("hoy");
    expect(relativeDay(new Date(2026, 11, 14, 9), now)).toBe("mañana");
    expect(relativeDay(new Date(2026, 11, 12, 9), now)).toBe("ayer");
    expect(relativeDay(new Date(2026, 11, 18, 9), now)).toBe("el viernes");
    expect(relativeDay(new Date(2026, 11, 28, 9), now)).toBe("el 28 de diciembre");
  });

  it("formatWhen va siempre en 24 h", () => {
    expect(formatWhen(new Date(2026, 11, 14, 19, 0), now)).toBe("mañana 19 hs");
    expect(formatWhen(new Date(2026, 11, 13, 9, 30), now)).toBe("hoy 9:30 hs");
    expect(shortHour(new Date(2026, 11, 13, 7, 5))).toBe("7:05");
  });

  it("la cuenta regresiva: en minutos u horas hoy, el día y la hora otro día", () => {
    expect(timeUntil(new Date(2026, 11, 13, 10, 45), now)).toBe("en 45 min");
    expect(timeUntil(new Date(2026, 11, 13, 10, 0, 20), now)).toBe("en 1 min");
    expect(timeUntil(new Date(2026, 11, 13, 12, 15), now)).toBe("en 2 h 15 min");
    expect(countdown(new Date(2026, 11, 13, 11), now)).toBe("en 1 h");
    expect(countdown(new Date(2026, 11, 14, 10), now)).toBe("mañana 10 hs");
  });

  it("duraciones y fecha larga", () => {
    expect(formatDuration(45)).toBe("45 min");
    expect(formatDuration(60)).toBe("1 h");
    expect(formatDuration(90)).toBe("1 h 30 min");
    expect(longDate(now)).toBe("Domingo 13 de diciembre");
  });

  it("isoLocal lleva el huso y vuelve al mismo instante", () => {
    const iso = isoLocal(new Date(2026, 11, 14, 19, 0));
    expect(iso).toMatch(/^2026-12-14T19:00:00[+-]\d{2}:\d{2}$/);
    expect(new Date(iso).getTime()).toBe(new Date(2026, 11, 14, 19, 0).getTime());
    expect(toLocalInput(new Date(2026, 0, 2, 8, 5))).toBe("2026-01-02T08:05");
  });
});

describe("fechas de las grillas", () => {
  it("el rango de días, con el mes una vez o los dos", () => {
    expect(daysRange(new Date(2026, 11, 14), new Date(2026, 11, 20))).toBe("14 al 20 de diciembre");
    expect(daysRange(new Date(2026, 11, 28), new Date(2027, 0, 3))).toBe(
      "28 de diciembre al 3 de enero",
    );
    expect(weekdayShort(new Date(2026, 11, 16))).toBe("Mié");
  });

  it("dateInZone: la fecha en el huso del calendario; sin huso o con uno raro, la local", () => {
    expect(dateInZone("2026-12-13T15:00:00Z", "Asia/Tokyo")).toEqual(new Date(2026, 11, 14));
    const local = new Date(2026, 11, 13, 10).toISOString();
    expect(dateInZone(local)).toEqual(new Date(2026, 11, 13));
    expect(dateInZone(local, "No/Existe")).toEqual(new Date(2026, 11, 13));
  });
});
