import { expand } from "@ynara/core/features/agenda/expand";
import { repeatLabel, repeatUntil } from "@ynara/core/features/reminders";
import { type DayEvent, isSpanning, lastDay, plural, timed, toDayEvents } from "./day";
import {
  addDays,
  capitalize,
  dateInZone,
  dayDiff,
  formatDuration,
  hhmm,
  isoLocal,
  MIN_MS,
  monthName,
  relativeDay,
  timeUntil,
} from "./time";

/**
 * Un evento dicho con palabras: cuándo es, cuánto falta, cada cuánto se repite y qué tiene
 * alrededor ese día. Todo puro y con `now` por parámetro.
 */

/** Desde cuántos minutos un hueco se cuenta como un rato libre. */
const FREE_MIN = 30;

/** «De hoy», «Del viernes» (de + el = del). */
const fromDay = (rel: string) => (rel.startsWith("el ") ? `Del ${rel.slice(3)}` : `De ${rel}`);
/** «a mañana», «al domingo» (a + el = al). */
const toDay = (rel: string) => (rel.startsWith("el ") ? `al ${rel.slice(3)}` : `a ${rel}`);

/**
 * Cuándo es: «Hoy, 10:00 a 11:30»; de día completo, «Hoy, todo el día» o «Del viernes al
 * domingo, todo el día»; con hora y de más de un día, de qué día y hora a cuál.
 */
export function eventWhen(event: DayEvent, now: Date): string {
  const first = relativeDay(event.start, now);
  if (!isSpanning(event)) return `${capitalize(first)}, ${hhmm(event.start)} a ${hhmm(event.end)}`;
  const last = lastDay(event);
  if (event.allDay) {
    if (dayDiff(last, event.start) === 0) return `${capitalize(first)}, todo el día`;
    return `${fromDay(first)} ${toDay(relativeDay(last, now))}, todo el día`;
  }
  return `${fromDay(first)} ${hhmm(event.start)} ${toDay(relativeDay(event.end, now))} ${hhmm(event.end)}`;
}

/** Cuánto dura: «45 min», «3 días». `null` si es un solo día completo (ya lo dice el cuándo). */
export function eventLength(event: DayEvent): string | null {
  if (!isSpanning(event)) {
    return formatDuration(Math.round((event.end.getTime() - event.start.getTime()) / MIN_MS));
  }
  const days = dayDiff(lastDay(event), event.start) + 1;
  return days > 1 ? plural(days, "día", "días") : null;
}

/** Cuánto falta: «en 45 min», «Ahora», «Ya pasó», «en 3 días». Mañana ya lo dice el cuándo. */
export function eventCountdown(event: DayEvent, now: Date): string | null {
  if (event.end <= now) return "Ya pasó";
  const days = dayDiff(event.start, now);
  if (event.start <= now) return "Ahora";
  if (days === 0) return timeUntil(event.start, now);
  return days > 1 ? `en ${days} días` : null;
}

export type Around = {
  /** El último que termina antes de que empiece, y el rato libre entre los dos (minutos). */
  before: DayEvent | null;
  freeBefore: number;
  /** El primero que empieza después de que termina, y el rato libre entre los dos. */
  after: DayEvent | null;
  freeAfter: number;
  /** El que más se pisa con este, y cuántos minutos. */
  clash: { event: DayEvent; minutes: number } | null;
};

/**
 * Lo que hay el día de un evento y lo que se cruza con él, aunque haya empezado la noche
 * anterior o empiece después de la medianoche. `null` si no entra entero en `[from, to)`, lo
 * que se trajo: ahí no se sabe si hay algo más.
 */
export function eventsNear(
  events: readonly DayEvent[],
  event: DayEvent,
  from: Date,
  to: Date,
): DayEvent[] | null {
  if (event.start < from || event.end > to) return null;
  return events.filter(
    (e) => dayDiff(e.start, event.start) === 0 || (e.start < event.end && e.end > event.start),
  );
}

const minutes = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / MIN_MS);

/** Lo que hay antes y después de un evento en la lista de su día. Lo de días enteros no cuenta. */
export function aroundEvent(list: readonly DayEvent[], event: DayEvent): Around {
  const others = timed(list).filter((e) => e.key !== event.key);
  let before: DayEvent | null = null;
  let after: DayEvent | null = null;
  let clash: Around["clash"] = null;
  for (const e of others) {
    if (e.end <= event.start) {
      if (!before || e.end > before.end) before = e;
    } else if (e.start >= event.end) {
      if (!after || e.start < after.start) after = e;
    } else {
      const from = e.start > event.start ? e.start : event.start;
      const to = e.end < event.end ? e.end : event.end;
      const shared = minutes(from, to);
      if (!clash || shared > clash.minutes) clash = { event: e, minutes: shared };
    }
  }
  // Un hueco es libre si nada más lo toca: el que se pisa puede ocuparlo.
  const free = (from: Date, to: Date) =>
    others.some((e) => e.start < to && e.end > from) ? 0 : minutes(from, to);
  const freeBefore = before ? free(before.end, event.start) : 0;
  const freeAfter = after ? free(event.end, after.start) : 0;
  return {
    before,
    after,
    clash,
    freeBefore: freeBefore >= FREE_MIN ? freeBefore : 0,
    freeAfter: freeAfter >= FREE_MIN ? freeAfter : 0,
  };
}

/** «5 h libres», «1 h libre». */
export function freeLabel(mins: number): string {
  return `${formatDuration(mins)} ${mins === 60 ? "libre" : "libres"}`;
}

/**
 * ¿La regla nombra días que acá son otros? Está en la zona del evento: un martes 22:30 de
 * Nueva York es miércoles en Buenos Aires.
 */
function namesOtherDays(rule: string, event: DayEvent): boolean {
  if (event.allDay || !/BY(?:MONTH)?DAY=/i.test(rule)) return false;
  const there = dateInZone(isoLocal(event.start), event.master.time_zone);
  return dayDiff(there, event.start) !== 0;
}

/**
 * Cada cuánto se repite: «Los miércoles, hasta el 3 de marzo» (con el año si no es el de
 * `now`). `null` si es una sola vez.
 */
export function eventRepeats(event: DayEvent, now: Date): string | null {
  if (!event.recurring) return null;
  const rules = (event.master.recurrence ?? []).filter((line) => /^(RRULE:)?FREQ=/i.test(line));
  const [rule] = rules;
  if (!rule || rules.length > 1 || namesOtherDays(rule, event)) return "Se repite";
  const until = repeatUntil(rule);
  return `${capitalize(repeatLabel(rule))}${
    until
      ? `, hasta el ${until.getDate()} de ${monthName(until)}${
          until.getFullYear() === now.getFullYear() ? "" : ` de ${until.getFullYear()}`
        }`
      : ""
  }`;
}

/** Las próximas fechas de una serie desde `now`. Vacío si no se entiende la regla. */
export function nextDates(event: DayEvent, now: Date, max = 4): Date[] {
  if (!event.recurring) return [];
  try {
    return toDayEvents(
      expand(event.master, { from: isoLocal(now), to: isoLocal(addDays(now, 366)) }),
    )
      .map((e) => e.start)
      .filter((d) => d > now)
      .slice(0, max);
  } catch {
    return [];
  }
}
