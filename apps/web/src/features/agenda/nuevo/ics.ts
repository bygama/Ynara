import type { DayEvent } from "./day";
import { eventRepeats } from "./eventView";
import { addDays, dateInZone, dayDiff, hhmm, isoLocal, longDate, MIN_MS } from "./time";

/** Un evento para afuera de Ynara: el archivo `.ics` (RFC 5545) y el texto para pegar. */

const escapeText = (text: string) => text.replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n");

const compact = (iso: string) => iso.slice(0, 19).replace(/[-:]/g, "");
const utc = (d: Date) => `${compact(d.toISOString())}Z`;
const dateOnly = (d: Date) => isoLocal(d).slice(0, 10).replace(/-/g, "");

/** Un renglón lleva hasta 75 bytes; lo que sigue va abajo, con un espacio adelante. */
function fold(line: string): string {
  const bytes = new TextEncoder();
  const out: string[] = [];
  let row = "";
  for (const char of line) {
    if (bytes.encode(row + char).length > 75) {
      out.push(row);
      row = " ";
    }
    row += char;
  }
  return [...out, row].join("\r\n");
}

/** La hora de reloj en `timeZone` y su diferencia con UTC («-0300»). */
function wallIn(at: Date, timeZone: string): { stamp: string; offset: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "longOffset",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    stamp: `${get("year")}${get("month")}${get("day")}T${get("hour")}${get("minute")}${get("second")}`,
    offset: get("timeZoneName").replace(/^GMT/, "").replace(":", "") || "+0000",
  };
}

/** El evento como archivo de calendario. De una serie sale la serie entera. */
export function toIcs(event: DayEvent, now: Date): string {
  const { master } = event;
  const zone = master.time_zone;
  const rules = master.recurrence ?? [];
  // Una serie va con su huso (la hora de reloj se repite); lo demás, en UTC.
  const inZone = rules.length > 0 && !event.allDay && zone;
  const start = !rules.length
    ? event.start
    : event.allDay
      ? dateInZone(master.start_at, zone)
      : new Date(master.start_at);
  const end = event.allDay
    ? addDays(start, dayDiff(event.end, event.start))
    : new Date(start.getTime() + master.duration_min * MIN_MS);
  const lines: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ynara//Agenda//ES"];
  if (inZone) {
    const { stamp, offset } = wallIn(start, zone);
    lines.push(
      "BEGIN:VTIMEZONE",
      `TZID:${zone}`,
      "BEGIN:STANDARD",
      `DTSTART:${stamp}`,
      `TZOFFSETFROM:${offset}`,
      `TZOFFSETTO:${offset}`,
      "END:STANDARD",
      "END:VTIMEZONE",
    );
  }
  const when = (name: string, at: Date) => {
    if (event.allDay) return `${name};VALUE=DATE:${dateOnly(at)}`;
    return inZone ? `${name};TZID=${zone}:${wallIn(at, zone).stamp}` : `${name}:${utc(at)}`;
  };
  lines.push(
    "BEGIN:VEVENT",
    `UID:${master.id}@ynara`,
    `DTSTAMP:${utc(now)}`,
    when("DTSTART", start),
    when("DTEND", end),
    `SUMMARY:${escapeText(event.title)}`,
  );
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  if (master.notes) lines.push(`DESCRIPTION:${escapeText(master.notes)}`);
  if (master.meeting_url) lines.push(`URL:${master.meeting_url}`);
  for (const rule of rules) lines.push(/^FREQ=/i.test(rule) ? `RRULE:${rule}` : rule);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** Baja el `.ics`. Se arma en el navegador: no sale nada a ningún lado. */
export function downloadIcs(event: DayEvent, now: Date): void {
  const url = URL.createObjectURL(new Blob([toIcs(event, now)], { type: "text/calendar" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "evento.ics";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** El evento para pegar en un mensaje, con la fecha entera (nada de «mañana»). */
export function toText(event: DayEvent, now: Date): string {
  const last = addDays(event.end, -1);
  const when = !event.allDay
    ? longDate(event.start) === longDate(event.end)
      ? `${longDate(event.start)}, ${hhmm(event.start)} a ${hhmm(event.end)}`
      : `${longDate(event.start)}, ${hhmm(event.start)} a ${longDate(event.end).toLowerCase()}, ${hhmm(event.end)}`
    : longDate(event.start) === longDate(last)
      ? `${longDate(event.start)}, todo el día`
      : `Del ${longDate(event.start).toLowerCase()} al ${longDate(last).toLowerCase()}`;
  return [event.title, when, eventRepeats(event, now), event.location, event.master.meeting_url]
    .filter(Boolean)
    .join("\n");
}
