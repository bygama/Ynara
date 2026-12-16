import { type CalendarInstance, expand } from "@ynara/core/features/agenda/expand";
import type { AgendaEvent, Mode, ReminderOut } from "@ynara/shared-schemas";
import {
  addDays,
  dateInZone,
  dayDiff,
  daysRange,
  isoLocal,
  MIN_MS,
  shortHour,
  startOfDay,
} from "./time";

const DAY_MIN = 24 * 60;

/**
 * El día como lo dibuja el hilo (Hoy y Agenda, diseño nuevo): instancias de eventos
 * (ya expandidas las series) y recordatorios, más las cuentas que se hacen en el
 * cliente (plan del 12/12): «Lo próximo», el rato libre y el resumen por modo.
 */

/**
 * Una ocurrencia concreta de un evento. `key` es única aunque la serie repita `id`.
 * De día completo (`allDay`), `start` son las 00:00 locales de su primer día y `end` las
 * 00:00 del día siguiente al último (el fin es exclusivo).
 */
export type DayEvent = {
  key: string;
  id: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  mode: Mode | null;
  location: string | null;
  recurring: boolean;
  master: AgendaEvent;
};

/**
 * ¿Es un evento importado de Google Calendar (ADR-041 D4)? Es de solo lectura en Ynara.
 * `source` es opcional: un backend viejo no lo manda y cuenta como de Ynara.
 */
export function isGoogleEvent(event: AgendaEvent): boolean {
  return event.source === "google";
}

/** Un recordatorio en el hilo, a su hora. `sent` (ya venció) cuenta como no hecho. */
export type DayReminder = {
  id: string;
  text: string;
  at: Date;
  done: boolean;
};

/** Instancias → eventos del hilo, sin los cancelados, en orden. */
export function toDayEvents(instances: readonly CalendarInstance[]): DayEvent[] {
  return instances
    .filter((i) => i.master.status !== "cancelled")
    .map((i) => {
      const at = new Date(i.start_at);
      // Día completo: `start_at` es una fecha (las 00:00 del huso del calendario) y la
      // duración, días enteros. Se lleva a días locales, sin hora.
      const allDay = i.master.all_day === true;
      const start = allDay ? dateInZone(i.start_at, i.master.time_zone) : at;
      const end = allDay
        ? addDays(start, Math.max(1, Math.round(i.master.duration_min / DAY_MIN)))
        : new Date(at.getTime() + i.master.duration_min * MIN_MS);
      return {
        key: `${i.master.id}@${at.getTime()}`,
        id: i.master.id,
        title: i.master.title,
        start,
        end,
        allDay,
        mode: i.master.mode ?? null,
        location: i.master.location ?? null,
        recurring: i.recurring,
        master: i.master,
      };
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * La ocurrencia de un evento que abre su hoja (un enlace `?evento=`): el evento
 * único tal cual; de una serie, la próxima desde ahora (o la primera, si la serie
 * ya terminó).
 */
export function occurrenceToShow(event: AgendaEvent, now: Date): DayEvent | null {
  const first: CalendarInstance = {
    master: event,
    start_at: event.start_at,
    recurring: Boolean(event.recurrence?.length),
  };
  if (!first.recurring) return toDayEvents([first])[0] ?? null;
  const [next] = expand(event, { from: isoLocal(now), to: isoLocal(addDays(now, 366)) });
  return toDayEvents([next ?? first])[0] ?? null;
}

/** Recordatorios → los del hilo (sin los cancelados), en orden. */
export function toDayReminders(items: readonly ReminderOut[]): DayReminder[] {
  return items
    .filter((r) => r.status !== "cancelled")
    .map((r) => ({ id: r.id, text: r.text, at: new Date(r.remind_at), done: r.status === "done" }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

type Spannable = { start: Date; end: Date; allDay: boolean };

/**
 * ¿Ocupa días enteros? Los de día completo y los que duran 24 h o más: no van a una
 * hora del día sino arriba de todo («Todo el día»), en cada día que cubren.
 */
export function isSpanning(e: Spannable): boolean {
  return e.allDay || e.end.getTime() - e.start.getTime() >= DAY_MIN * MIN_MS;
}

/** El último día que toca (el fin es exclusivo: uno que termina a las 00:00 no toca ese día). */
export function lastDay(e: Spannable): Date {
  return startOfDay(new Date(Math.max(e.start.getTime(), e.end.getTime() - 1)));
}

/** ¿Toca el día `day`? */
export function coversDay(e: Spannable, day: Date): boolean {
  return dayDiff(e.start, day) <= 0 && dayDiff(lastDay(e), day) >= 0;
}

/** Los que van a una hora, sin los de días enteros: lo que entra en las cuentas del día. */
export function timed<T extends Spannable>(list: readonly T[]): T[] {
  return list.filter((e) => !isSpanning(e));
}

/** «Todo el día», o los días que toma: «Del 14 al 16 de diciembre». */
export function spanLabel(e: Spannable): string {
  const last = lastDay(e);
  return dayDiff(last, e.start) === 0 ? "Todo el día" : `Del ${daysRange(e.start, last)}`;
}

const isSpannable = (x: object): x is Spannable => "end" in x && "allDay" in x;

/**
 * Lo del día `day`: lo que arranca ese día y, además, lo de días enteros que lo cubre
 * (un viaje de tres días está en los tres), primero.
 */
export function onDay<T extends { start: Date } | { at: Date }>(
  items: readonly T[],
  day: Date,
): T[] {
  const whole: T[] = [];
  const rest: T[] = [];
  for (const x of items) {
    if (isSpannable(x) && isSpanning(x)) {
      if (coversDay(x, day)) whole.push(x);
    } else if (dayDiff("start" in x ? x.start : x.at, day) === 0) rest.push(x);
  }
  return [...whole, ...rest];
}

/**
 * Los próximos días con algo, desde `from` y por `days` días, hasta `max`: el día (`at`,
 * días desde `from`) y su lista. Con `skipContinued` (la pila de Agenda), lo que sigue de
 * un día ya contado (un viaje de sábado a domingo) no vuelve a contar: el día lleva solo
 * lo nuevo y, si no le queda nada, no entra. Se compara la ocurrencia (`key`), así una
 * serie diaria cuenta cada día.
 */
export function daysAhead(
  events: readonly DayEvent[],
  from: Date,
  days: number,
  max: number,
  skipContinued = false,
): { at: number; list: DayEvent[] }[] {
  const out: { at: number; list: DayEvent[] }[] = [];
  const seen = new Set<string>();
  for (let k = 0; k < days && out.length < max; k++) {
    const list = onDay(events, addDays(from, k)).filter((e) => !skipContinued || !seen.has(e.key));
    if (!list.length) continue;
    for (const e of list) seen.add(e.key);
    out.push({ at: k, list });
  }
  return out;
}

/** Lo que viene desde `now` en los próximos `days` días, en orden. Sin lo de días enteros. */
export function upcoming(events: readonly DayEvent[], now: Date, days = 14): DayEvent[] {
  const limit = addDays(now, days).getTime();
  return timed(events).filter((e) => e.start > now && e.start.getTime() < limit);
}

/**
 * La frase del «Ahora» cuando no hay nada para proponer: lo que pasa en este momento.
 * Lo de días enteros no cuenta: con un feriado no «estás en» nada hasta las 0.
 */
export function nowLine(todays: readonly DayEvent[], now: Date): string {
  const list = timed(todays);
  const live = list.find((e) => e.start <= now && now < e.end);
  if (live) return `Estás en ${live.title} hasta las ${shortHour(live.end)}.`;
  const next = list.find((e) => e.start > now);
  if (next) return `Tenés libre hasta las ${shortHour(next.start)}.`;
  return list.length ? "Ya pasó todo lo de hoy." : "Hoy no tenés nada agendado.";
}

/**
 * El primer hueco libre de hoy de `mins` minutos, de media hora en media hora, con
 * veinte minutos de aire desde ahora y hasta las 21. `null` si no hay. Lo de días
 * enteros no ocupa horas.
 */
export function firstGap(todays: readonly DayEvent[], now: Date, mins: number): Date | null {
  const from = new Date(now);
  from.setSeconds(0, 0);
  from.setMinutes(Math.ceil((now.getMinutes() + 20) / 30) * 30);
  const until = new Date(now).setHours(21, 0, 0, 0);
  const busy = timed(todays);
  for (let s = from.getTime(); s + mins * MIN_MS <= until; s += 30 * MIN_MS) {
    const e = s + mins * MIN_MS;
    if (!busy.some((ev) => s < ev.end.getTime() && ev.start.getTime() < e)) return new Date(s);
  }
  return null;
}

/**
 * El rato libre más largo del día, entre las 8 y las 22 (hoy, desde ahora), de al
 * menos media hora. `null` si no hay. Lo de días enteros no ocupa horas.
 */
export function longestFree(list: readonly DayEvent[], day: Date, now: Date): [Date, Date] | null {
  const from = new Date(day);
  from.setHours(8, 0, 0, 0);
  let t = dayDiff(day, now) === 0 ? Math.max(from.getTime(), now.getTime()) : from.getTime();
  const end = new Date(day).setHours(22, 0, 0, 0);
  if (dayDiff(day, now) < 0) return null;
  let best: [number, number] | null = null;
  const consider = (a: number, b: number) => {
    if (b - a >= 30 * MIN_MS && (!best || b - a > best[1] - best[0])) best = [a, b];
  };
  for (const e of timed(list)) {
    consider(t, Math.min(e.start.getTime(), end));
    t = Math.max(t, e.end.getTime());
  }
  consider(t, end);
  const found: [number, number] | null = best;
  return found ? [new Date(found[0]), new Date(found[1])] : null;
}

/** De qué está hecho el día: cuántos eventos por modo (los sin modo, como `null`), de más a menos. */
export function modeCounts(list: readonly DayEvent[]): [Mode | null, number][] {
  const count = new Map<Mode | null, number>();
  for (const e of list) count.set(e.mode, (count.get(e.mode) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]);
}

/** «3 eventos», «1 recordatorio». */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
