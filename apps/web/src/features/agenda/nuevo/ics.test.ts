import type { AgendaEvent } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { type DayEvent, toDayEvents } from "./day";
import { toIcs, toText } from "./ics";

const NOW = new Date(2026, 11, 14, 12, 0);

function ev(over: Partial<AgendaEvent> = {}) {
  const master: AgendaEvent = {
    id: "0193d001-0000-4000-8000-000000000001",
    title: "Dentista",
    start_at: "2026-12-16T19:00:00.000Z",
    duration_min: 45,
    mode: null,
    status: "confirmed",
    location: null,
    ...over,
  };
  const recurring = Boolean(master.recurrence?.length);
  return toDayEvents([{ master, start_at: master.start_at, recurring }])[0] as DayEvent;
}
const lines = (e: DayEvent) => toIcs(e, NOW).replace(/\r\n /g, "").split("\r\n");

describe("el archivo .ics", () => {
  it("un evento con hora va en UTC, con el texto escapado", () => {
    const out = lines(ev({ title: "Dentista; control, 2", notes: "Uno\nDos" }));
    expect(out[0]).toBe("BEGIN:VCALENDAR");
    expect(out).toContain("DTSTART:20261216T190000Z");
    expect(out).toContain("DTEND:20261216T194500Z");
    expect(out).toContain("SUMMARY:Dentista\\; control\\, 2");
    expect(out).toContain("DESCRIPTION:Uno\\nDos");
  });

  it("una serie lleva su huso y sus reglas, así la hora no se corre", () => {
    const out = lines(
      ev({
        time_zone: "America/Argentina/Buenos_Aires",
        recurrence: ["RRULE:FREQ=WEEKLY", "EXDATE:20261223T190000Z"],
      }),
    );
    expect(out).toContain("DTSTART;TZID=America/Argentina/Buenos_Aires:20261216T160000");
    expect(out).toContain("TZOFFSETTO:-0300");
    expect(out).toContain("RRULE:FREQ=WEEKLY");
    expect(out).toContain("EXDATE:20261223T190000Z");
  });

  const newYork = (recurrence: string[], start_at = "2026-12-16T14:00:00.000Z") =>
    lines(ev({ start_at, time_zone: "America/New_York", recurrence }));

  it("«hasta» y los días salteados van del mismo tipo que el comienzo", () => {
    const out = newYork(["RRULE:FREQ=WEEKLY;UNTIL=20270114", "EXDATE;VALUE=DATE:20261223"]);
    // El 14 entero, en Nueva York.
    expect(out).toContain("RRULE:FREQ=WEEKLY;UNTIL=20270115T045959Z");
    expect(out).toContain("EXDATE;TZID=America/New_York:20261223T090000");
    const allDay = lines(
      ev({
        start_at: new Date(2026, 11, 16).toISOString(),
        duration_min: 24 * 60,
        all_day: true,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        recurrence: ["RRULE:FREQ=DAILY;UNTIL=20270114"],
      }),
    );
    expect(allDay).toContain("RRULE:FREQ=DAILY;UNTIL=20270114");
  });

  it("el huso dice cuándo cambia la hora", () => {
    const text = newYork(["RRULE:FREQ=WEEKLY"]).join("\n");
    expect(text).toContain(
      "BEGIN:DAYLIGHT\nDTSTART:20270314T020000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0400\nEND:DAYLIGHT",
    );
    expect(text).toContain(
      "BEGIN:STANDARD\nDTSTART:20271107T020000\nTZOFFSETFROM:-0400\nTZOFFSETTO:-0500\nEND:STANDARD",
    );
  });

  it("una serie vieja lleva los cambios de hora que vienen, no solo los de sus primeros años", () => {
    const old = lines(
      ev({
        start_at: "2010-01-06T14:00:00.000Z",
        time_zone: "America/New_York",
        recurrence: ["RRULE:FREQ=WEEKLY"],
      }),
    );
    expect(old).toContain("DTSTART:20270314T020000");
    expect(old).toContain("DTSTART:20351104T020000");
  });

  it("arranca en la primera fecha de la regla, no en una que ya no es de la serie", () => {
    // La serie pasó de los miércoles a los lunes: `start_at` sigue siendo un miércoles.
    const out = newYork(["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
    expect(out).toContain("DTSTART;TZID=America/New_York:20261221T090000");
    expect(out).toContain("DTEND;TZID=America/New_York:20261221T094500");
  });

  it("un salto de línea suelto no parte el renglón", () => {
    expect(lines(ev({ notes: "Uno\rDos\r\nTres" }))).toContain("DESCRIPTION:Uno\\nDos\\nTres");
  });

  it("de día completo, solo las fechas; el fin es el día siguiente", () => {
    const start = new Date(2026, 11, 16).toISOString();
    const out = lines(ev({ start_at: start, duration_min: 2 * 24 * 60, all_day: true }));
    expect(out).toContain("DTSTART;VALUE=DATE:20261216");
    expect(out).toContain("DTEND;VALUE=DATE:20261218");
  });

  it("ningún renglón pasa los 75 bytes, y al unirlos vuelve el texto", () => {
    const title = "Reunión con cátedra ñandú ".repeat(8).trim();
    const raw = toIcs(ev({ title }), NOW);
    for (const line of raw.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(lines(ev({ title }))).toContain(`SUMMARY:${title}`);
  });
});

describe("copiar como texto", () => {
  it("la fecha entera, el lugar y el enlace, un dato por renglón", () => {
    const start = new Date(2026, 11, 16, 16, 0).toISOString();
    const e = ev({ start_at: start, location: "Rivadavia 123", meeting_url: "https://m.test/a" });
    expect(toText(e, NOW)).toBe(
      "Dentista\nMiércoles 16 de diciembre, 16:00 a 16:45\nRivadavia 123\nhttps://m.test/a",
    );
  });
});
