/**
 * **Expansión de recurrencia** (CALENDAR-RESEARCH-2026 §1.3, ADR-023). Convierte
 * un `AgendaEvent` (único o recurrente) en las **instancias concretas** que caen
 * en un rango `[from, to]`, listo para renderizar o servir desde `/v1/events`.
 *
 * Pura y platform-agnostic (web + mobile + backend la consumen). El engine es
 * `rrule-temporal` sobre `Temporal` (wall-clock + TZID), que NO se corre en los
 * cambios de DST — el motivo por el que `recurrence` exige `time_zone`
 * (invariante del schema). En RN/Hermes corre con `@js-temporal/polyfill`
 * (spike pendiente — ver guía mobile).
 */

import { Temporal } from "@js-temporal/polyfill";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { RRuleTemporal } from "rrule-temporal";

const MS_PER_MIN = 60_000;

/** Rango `[from, to]` (ISO con offset) sobre el que se expande. */
export type DateRange = {
  from: string;
  to: string;
};

/** Una instancia concreta de un evento dentro del rango. */
export type CalendarInstance = {
  /** Evento madre (la serie, o el evento único). */
  master: AgendaEvent;
  /** Inicio concreto de esta instancia (ISO con offset). El fin se deriva de `master.duration_min`. */
  start_at: string;
  /** `true` si la generó la recurrencia; `false` si es el evento único. */
  recurring: boolean;
};

/** ¿El bloque `[start, start+dur]` solapa el rango `[from, to)`? */
function overlaps(startIso: string, durationMin: number, from: number, to: number): boolean {
  const start = new Date(startIso).getTime();
  const end = start + durationMin * MS_PER_MIN;
  return start < to && end > from;
}

/** `ZonedDateTime` → `YYYYMMDDTHHMMSS` (wall-clock local; el TZID da el huso). */
function formatDtstart(zdt: Temporal.ZonedDateTime): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${zdt.year}${p(zdt.month)}${p(zdt.day)}T${p(zdt.hour)}${p(zdt.minute)}${p(zdt.second)}`;
}

/** Un `YYYYMMDD[THHMMSS[Z]]`: el instante, o el día si no trae hora. */
function parseStamp(stamp: string, tz: string): Temporal.Instant | Temporal.PlainDate {
  if (!stamp.includes("T")) return Temporal.PlainDate.from(stamp);
  if (stamp.endsWith("Z")) {
    return Temporal.PlainDateTime.from(stamp.slice(0, -1)).toZonedDateTime("UTC").toInstant();
  }
  return Temporal.PlainDateTime.from(stamp).toZonedDateTime(tz).toInstant();
}

/**
 * La regla con su `UNTIL` en UTC, que es como lo lee el motor. Sin huso es la hora del
 * evento, y una fecha sola incluye ese día entero: lo mismo que entiende el backend.
 */
export function untilInUtc(line: string, tz: string): string {
  return line.replace(/UNTIL=([^;]+)/i, (_part, raw: string) => {
    const until = parseStamp(raw.toUpperCase(), tz);
    const instant =
      until instanceof Temporal.PlainDate
        ? until.toZonedDateTime({ timeZone: tz, plainTime: "23:59:59" }).toInstant()
        : until;
    return `UNTIL=${formatDtstart(instant.toZonedDateTimeISO("UTC"))}Z`;
  });
}

/** Un `EXDATE` no lleva milisegundos: se compara al segundo. */
const toSecond = (at: { epochMilliseconds: number }) => Math.floor(at.epochMilliseconds / 1000);

/** Las fechas que se saltean (`EXDATE`): por instante o, sin hora, el día entero. */
function readExdates(lines: readonly string[], tz: string) {
  const instants = new Set<number>();
  const days = new Set<string>();
  for (const line of lines) {
    const cut = line.lastIndexOf(":");
    const zone = /;TZID=([^;:]+)/i.exec(line.slice(0, cut))?.[1] ?? tz;
    for (const stamp of line.slice(cut + 1).split(",")) {
      const when = parseStamp(stamp.trim().toUpperCase(), zone);
      if (when instanceof Temporal.PlainDate) days.add(when.toString());
      else instants.add(toSecond(when));
    }
  }
  return { instants, days };
}

/** Los inicios (ISO con offset) de una serie que pueden tocar el rango. Lanza si no se entiende alguna línea. */
function seriesStarts(
  event: AgendaEvent,
  recurrence: readonly string[],
  tz: string,
  after: Date,
  to: Date,
): string[] {
  const first = Temporal.Instant.from(event.start_at).toZonedDateTimeISO(tz);
  const skipped = readExdates(
    recurrence.filter((line) => /^EXDATE/i.test(line)),
    tz,
  );
  const lines = recurrence
    .filter((line) => !/^EXDATE/i.test(line))
    .map((line) => untilInUtc(line, tz));
  const rule = new RRuleTemporal({
    rruleString: [`DTSTART;TZID=${tz}:${formatDtstart(first)}`, ...lines].join("\n"),
  });
  // Con hora propia en la regla o en una fecha suelta, manda esa.
  const ownTime = lines.some((line) => /^RDATE|BY(HOUR|MINUTE|SECOND)=/i.test(line));
  return rule
    .between(after, to, false)
    .map((at) => {
      // Donde el reloj salta a medianoche (Santiago), el motor sigue de largo con la hora
      // corrida: cada fecha vuelve a la suya.
      if (event.all_day) return at.startOfDay();
      return ownTime ? at : at.withPlainTime(first.toPlainTime());
    })
    .filter(
      (at) => !skipped.days.has(at.toPlainDate().toString()) && !skipped.instants.has(toSecond(at)),
    )
    .map((at) => at.toString({ timeZoneName: "never" }));
}

/**
 * Expande un evento a sus instancias en `[from, to]`.
 *
 * - **Único** (`recurrence` null/vacío): devuelve `[el evento]` si solapa el rango.
 * - **Recurrente**: arma el `DTSTART;TZID=…` desde `start_at`+`time_zone`, le suma las
 *   líneas `recurrence` (RRULE/RDATE/EXDATE) y expande con `rrule-temporal`, filtrando las
 *   instancias que realmente solapan el rango. Si alguna línea no se entiende, vale solo su
 *   primera fecha, como en el backend (`event_starts`): una regla rara no tumba la agenda.
 */
export function expand(event: AgendaEvent, range: DateRange): CalendarInstance[] {
  const from = new Date(range.from).getTime();
  const to = new Date(range.to).getTime();
  const rec = event.recurrence;
  const recurring = Boolean(rec?.length);
  const first = (): CalendarInstance[] =>
    overlaps(event.start_at, event.duration_min, from, to)
      ? [{ master: event, start_at: event.start_at, recurring }]
      : [];
  if (!rec?.length) return first();

  // El schema garantiza `time_zone` cuando hay `recurrence`; guard defensivo.
  const tz = event.time_zone;
  if (!tz) throw new Error("expand: evento recurrente sin time_zone");

  // Ampliamos el `after` por la duración para no perder ocurrencias que
  // empezaron antes de `from` pero siguen activas dentro del rango. El borde
  // derecho lo decide `overlaps` (half-open `start < to`), no el `inc` de
  // `between` → lo dejamos en `false` para no contradecir esa semántica.
  const after = new Date(from - event.duration_min * MS_PER_MIN);
  let starts: string[];
  try {
    starts = seriesStarts(event, rec, tz, after, new Date(to));
  } catch {
    return first();
  }
  return starts
    .map((start_at): CalendarInstance => ({ master: event, start_at, recurring: true }))
    .filter((inst) => overlaps(inst.start_at, event.duration_min, from, to));
}

/**
 * Expande una lista de eventos a todas sus instancias en `[from, to]`, ordenadas
 * por inicio. Es lo que devolvería `GET /v1/events?from&to` (instancias ya
 * expandidas) y lo que consumen las vistas.
 */
export function expandAll(events: readonly AgendaEvent[], range: DateRange): CalendarInstance[] {
  return events
    .flatMap((event) => expand(event, range))
    .sort((a, b) => a.start_at.localeCompare(b.start_at));
}
