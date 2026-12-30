import { untilInUtc } from "@ynara/core/features/agenda/expand";
import type { DayEvent } from "./day";
import { eventRepeats, firstDate, isRule } from "./eventView";
import { addDays, dateInZone, dayDiff, hhmm, isoLocal, longDate, MIN_MS } from "./time";

/** Un evento para afuera de Ynara: el archivo `.ics` (RFC 5545) y el texto para pegar. */

const escapeText = (text: string) => text.replace(/([\\;,])/g, "\\$1").replace(/\r\n?|\n/g, "\\n");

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

const DAY_MS = 24 * 60 * MIN_MS;
/** Hasta cuándo se dicen los cambios de hora de una serie, desde hoy o desde que empieza. */
const ZONE_YEARS = 10;

/**
 * El huso con sus cambios de hora, uno por uno: la norma pide el bloque, y un solo desfase
 * correría la hora en verano. Un huso sin cambios lleva uno solo.
 */
function zoneLines(zone: string, from: Date, now: Date): string[] {
  const block = (kind: string, stamp: string, before: string, after: string) => [
    `BEGIN:${kind}`,
    `DTSTART:${stamp}`,
    `TZOFFSETFROM:${before}`,
    `TZOFFSETTO:${after}`,
    `END:${kind}`,
  ];
  const offsetAt = (at: number) => wallIn(new Date(at), zone).offset;
  const { stamp, offset } = wallIn(from, zone);
  const lines = ["BEGIN:VTIMEZONE", `TZID:${zone}`, ...block("STANDARD", stamp, offset, offset)];
  let before = offset;
  const last = Math.max(from.getTime(), now.getTime()) + ZONE_YEARS * 366 * DAY_MS;
  for (let at = from.getTime(); at < last; at += 7 * DAY_MS) {
    const after = offsetAt(at + 7 * DAY_MS);
    if (after === before) continue;
    // El minuto en que cambia, buscado por mitades dentro de la semana.
    let low = at;
    let high = at + 7 * DAY_MS;
    while (high - low > MIN_MS) {
      const mid = low + Math.floor((high - low) / 2 / MIN_MS) * MIN_MS;
      if (offsetAt(mid) === before) low = mid;
      else high = mid;
    }
    // La hora de reloj que se deja, no la nueva.
    const minutes = (o: string) =>
      (Number(o.slice(1, 3)) * 60 + Number(o.slice(3, 5))) * (o[0] === "-" ? -1 : 1);
    const wall = compact(new Date(high + minutes(before) * MIN_MS).toISOString());
    lines.push(
      ...block(minutes(after) > minutes(before) ? "DAYLIGHT" : "STANDARD", wall, before, after),
    );
    before = after;
  }
  return [...lines, "END:VTIMEZONE"];
}

function untilUtc(rule: string, zone: string): string {
  try {
    return untilInUtc(rule, zone);
  } catch {
    return rule;
  }
}

/** El evento como archivo de calendario. De una serie sale la serie entera. */
export function toIcs(event: DayEvent, now: Date): string {
  const { master } = event;
  const zone = master.time_zone;
  const rules = master.recurrence ?? [];
  // Una serie va con su huso (la hora de reloj se repite); lo demás, en UTC.
  const inZone = rules.length > 0 && !event.allDay && zone;
  // La primera fecha que da la regla: `start_at` puede ser de antes de cambiarla de día.
  const first =
    firstDate({ ...master, recurrence: rules.filter((l) => !/^EXDATE/i.test(l)) }) ??
    master.start_at;
  const start = !rules.length
    ? event.start
    : event.allDay
      ? dateInZone(first, zone)
      : new Date(first);
  const end = event.allDay
    ? addDays(start, dayDiff(event.end, event.start))
    : new Date(start.getTime() + master.duration_min * MIN_MS);
  const lines: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ynara//Agenda//ES"];
  if (inZone) lines.push(...zoneLines(zone, start, now));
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
  for (const line of rules) {
    const rule = /^FREQ=/i.test(line) ? `RRULE:${line}` : line;
    // «Hasta» tiene que ser del mismo tipo que el comienzo: con hora, en UTC.
    if (inZone && isRule(rule)) lines.push(untilUtc(rule, zone));
    else if (inZone && /^EXDATE[^:]*VALUE=DATE:/i.test(rule)) {
      // Lo mismo con un día salteado entero: es la fecha de ese día, a su hora.
      const time = wallIn(start, zone).stamp.slice(8);
      const days = rule.slice(rule.indexOf(":") + 1).split(",");
      lines.push(`EXDATE;TZID=${zone}:${days.map((d) => d.trim() + time).join(",")}`);
    } else lines.push(rule);
  }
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
