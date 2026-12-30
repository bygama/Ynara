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
