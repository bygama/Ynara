import { type CalendarInstance, expand } from "@ynara/core/features/agenda/expand";
import { repeatLabel, repeatUntil } from "@ynara/core/features/reminders";
import type { AgendaEvent, Mode, ReminderOut } from "@ynara/shared-schemas";
import {
  addDays,
  capitalize,
  dateInZone,
  dayDiff,
  daysRange,
  isoLocal,
  MIN_MS,
  relativeDay,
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
  /** El instante guardado. De día completo, las 00:00 en el huso del evento y no en el de acá. */
  at: Date;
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
  /** La serie, o él mismo si avisa una vez: con `at`, es la misma fila aunque cambie el `id`. */
  series: string;
  text: string;
  at: Date;
  done: boolean;
  /** «todos los días», si se repite. */
  repeats?: string;
  /** Una repetición de otro día: todavía no se puede dar por hecha. */
  ahead?: boolean;
};

/** La identidad de la fila en pantalla: no cambia al darla por hecha, aunque cambie su `id`. */
export function reminderKey(r: DayReminder): string {
  return `${r.series}@${r.at.getTime()}`;
}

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
        at,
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

/**
 * Recordatorios → los del hilo (sin los cancelados), en orden. Uno que se repite viene en
 * una fila con su próxima fecha, más una por cada día que ya pasó (`series_id`): las dos
 * dicen cada cuánto, y la serie se da por hecha solo el día que toca.
 */
export function toDayReminders(items: readonly ReminderOut[], now: Date): DayReminder[] {
  const rules = new Map(items.map((r) => [r.id, r.recurrence]));
  return items
    .filter((r) => r.status !== "cancelled")
    .map((r) => {
      const rule = r.recurrence ?? (r.series_id ? rules.get(r.series_id) : null);
      const at = new Date(r.remind_at);
      return {
        id: r.id,
        series: r.series_id ?? r.id,
        text: r.text,
        at,
        done: r.status === "done",
        ...(rule ? { repeats: repeatLabel(rule) } : {}),
        ...(r.recurrence && dayDiff(at, now) > 0 ? { ahead: true } : {}),
      };
    })
    .filter((r, _, all) => !all.some((o) => o.id === r.series && o !== r && sameRow(o, r)))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Un día hecho antes de hora y la serie movida a esa misma hora: queda la serie, que avisa. */
const sameRow = (a: DayReminder, b: DayReminder) => a.at.getTime() === b.at.getTime();

/**
 * Las repeticiones que caen en `days` días desde `day`, después de la próxima fecha de cada
 * serie (esa ya está en la lista). Son solo para ver: el backend guarda una fecha por vez.
 */
export function repeatsOn(items: readonly ReminderOut[], day: Date, days = 1): DayReminder[] {
  const first = startOfDay(day);
  const end = addDays(first, days);
  return items.flatMap((r) => {
    if (!r.recurrence || r.status === "cancelled") return [];
    const after = addDays(new Date(r.remind_at), 1);
    const from = after > first ? after : first;
    if (from >= end) return [];
    const range = { from: isoLocal(from), to: isoLocal(end) };
    // `UNTIL` en UTC, como lo pide el motor: una fecha sola incluye ese día, como el backend.
    const until = repeatUntil(r.recurrence)
      ?.toISOString()
      .replace(/[-:]|\.\d+/g, "");
    const series: AgendaEvent = {
      id: r.id,
      title: r.text,
      start_at: r.remind_at,
      duration_min: 1,
      mode: null,
      status: "confirmed",
      location: null,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      all_day: false,
      recurrence: [until ? r.recurrence.replace(/UNTIL=[^;]+/i, `UNTIL=${until}`) : r.recurrence],
    };
    let dates: CalendarInstance[];
    try {
      dates = expand(series, range);
    } catch {
      return []; // una regla que este navegador no entiende no tumba la Agenda
    }
    const repeats = repeatLabel(r.recurrence);
    return dates.map((d) => ({
      id: r.id,
      series: r.id,
      text: r.text,
      at: new Date(d.start_at),
      done: false,
      repeats,
      ahead: true,
    }));
  });
}

/** Un recordatorio con lugar en la grilla de la semana: media hora, sin pasar al otro día. */
export function reminderSlot(r: DayReminder): DayEvent {
  const end = Math.min(r.at.getTime() + 30 * MIN_MS, addDays(r.at, 1).getTime());
  return {
    key: reminderKey(r),
    id: r.id,
    title: r.text,
    start: r.at,
    end: new Date(end),
    at: r.at,
    allDay: false,
    mode: null,
    location: null,
    recurring: Boolean(r.repeats),
    master: {
      id: r.id,
      title: r.text,
      start_at: r.at.toISOString(),
      duration_min: 30,
      mode: null,
      status: "confirmed",
      location: null,
    },
  };
}

export type PostponeOption = { id: "diez" | "hora" | "dia"; label: string; at: Date };

/**
 * A cuándo se puede pasar un recordatorio. Si ya sonó, se cuenta desde ahora; si falta,
 * desde su hora («En 10 minutos» lo adelantaría). Al otro día va a la misma hora, salvo que
 * ese día ya le toque repetirse: sonaría dos veces.
 */
export function postponeOptions(
  r: DayReminder,
  items: readonly ReminderOut[],
  now: Date,
): PostponeOption[] {
  if (r.done || r.ahead) return [];
  const due = r.at.getTime() <= now.getTime();
  const base = due ? now : r.at;
  const later = (min: number) => new Date(base.getTime() + min * MIN_MS);
  const day = addDays(base, 1);
  const nextDay = new Date(day);
  nextDay.setHours(r.at.getHours(), r.at.getMinutes(), r.at.getSeconds(), 0);
  const repeatsThen =
    items.some((x) => x.id === r.series && x.recurrence && sameDay(new Date(x.remind_at), day)) ||
    repeatsOn(items, day).some((x) => x.series === r.series);
  return [
    { id: "diez", label: due ? "En 10 minutos" : "10 minutos más tarde", at: later(10) },
    { id: "hora", label: due ? "En 1 hora" : "1 hora más tarde", at: later(60) },
    ...(repeatsThen
      ? []
      : [
          {
            id: "dia" as const,
            label: capitalize(relativeDay(nextDay, now)),
            at: nextDay,
          },
        ]),
  ];
}

const sameDay = (a: Date, b: Date) => dayDiff(a, b) === 0;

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
 * El próximo rato libre de `mins` minutos desde `start`: ese día, o uno de los dos que
 * siguen, de 8 a 22 y nunca antes de ahora. `null` si no hay. `events` tiene que traer los
 * tres días. `fits`: si el día sirve (los de una repetición).
 */
export function nextFree(
  events: readonly DayEvent[],
  start: Date,
  mins: number,
  now: Date,
  fits: (at: Date) => boolean = () => true,
): Date | null {
  const busy = timed(events);
  const half = 30 * MIN_MS;
  for (let k = 0; k < 3; k++) {
    const day = addDays(start, k);
    const until = new Date(day).setHours(22, 0, 0, 0);
    const from = Math.max(new Date(day).setHours(8, 0, 0, 0), k ? 0 : +start, now.getTime());
    for (let s = Math.ceil(from / half) * half; s + mins * MIN_MS <= until; s += half) {
      const e = s + mins * MIN_MS;
      if (busy.some((ev) => s < ev.end.getTime() && ev.start.getTime() < e)) continue;
      const at = new Date(s);
      if (fits(at)) return at;
      // No es un día de los suyos: se prueba con el que sigue.
      break;
    }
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
