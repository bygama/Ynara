import { type CalendarInstance, expand } from "@ynara/core/features/agenda/expand";
import type { AgendaEvent, Mode, ReminderOut } from "@ynara/shared-schemas";
import { addDays, dayDiff, isoLocal, MIN_MS, shortHour } from "./time";

/**
 * El día como lo dibuja el hilo (Hoy y Agenda, diseño nuevo): instancias de eventos
 * (ya expandidas las series) y recordatorios, más las cuentas que se hacen en el
 * cliente (plan del 12/12): «Lo próximo», el rato libre y el resumen por modo.
 */

/** Una ocurrencia concreta de un evento. `key` es única aunque la serie repita `id`. */
export type DayEvent = {
  key: string;
  id: string;
  title: string;
  start: Date;
  end: Date;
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
      const start = new Date(i.start_at);
      return {
        key: `${i.master.id}@${start.getTime()}`,
        id: i.master.id,
        title: i.master.title,
        start,
        end: new Date(start.getTime() + i.master.duration_min * MIN_MS),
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

/** Lo que arranca el día `day`. */
export function onDay<T extends { start: Date } | { at: Date }>(
  items: readonly T[],
  day: Date,
): T[] {
  return items.filter((x) => dayDiff("start" in x ? x.start : x.at, day) === 0);
}

/** Lo que viene desde `now` en los próximos `days` días, en orden. */
export function upcoming(events: readonly DayEvent[], now: Date, days = 14): DayEvent[] {
  const limit = addDays(now, days).getTime();
  return events.filter((e) => e.start > now && e.start.getTime() < limit);
}

/** La frase del «Ahora» cuando no hay nada para proponer: lo que pasa en este momento. */
export function nowLine(todays: readonly DayEvent[], now: Date): string {
  const live = todays.find((e) => e.start <= now && now < e.end);
  if (live) return `Estás en ${live.title} hasta las ${shortHour(live.end)}.`;
  const next = todays.find((e) => e.start > now);
  if (next) return `Tenés libre hasta las ${shortHour(next.start)}.`;
  return todays.length ? "Ya pasó todo lo de hoy." : "Hoy no tenés nada agendado.";
}

/**
 * El primer hueco libre de hoy de `mins` minutos, de media hora en media hora, con
 * veinte minutos de aire desde ahora y hasta las 21. `null` si no hay.
 */
export function firstGap(todays: readonly DayEvent[], now: Date, mins: number): Date | null {
  const from = new Date(now);
  from.setSeconds(0, 0);
  from.setMinutes(Math.ceil((now.getMinutes() + 20) / 30) * 30);
  const until = new Date(now).setHours(21, 0, 0, 0);
  for (let s = from.getTime(); s + mins * MIN_MS <= until; s += 30 * MIN_MS) {
    const e = s + mins * MIN_MS;
    if (!todays.some((ev) => s < ev.end.getTime() && ev.start.getTime() < e)) return new Date(s);
  }
  return null;
}

/**
 * El rato libre más largo del día, entre las 8 y las 22 (hoy, desde ahora), de al
 * menos media hora. `null` si no hay.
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
  for (const e of list) {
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
