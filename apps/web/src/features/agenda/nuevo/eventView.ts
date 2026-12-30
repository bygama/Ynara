import { expand } from "@ynara/core/features/agenda/expand";
import { repeatLabel, repeatUntil } from "@ynara/core/features/reminders";
import type { AgendaEvent } from "@ynara/shared-schemas";
import type { CSSProperties } from "react";
import {
  type DayEvent,
  isGoogleEvent,
  isSpanning,
  lastDay,
  plural,
  spanLabel,
  timed,
  toDayEvents,
} from "./day";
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

/** Un evento como lo dibuja cualquier vista: todas dicen lo mismo de la misma forma. */
export type EventView = {
  /** Ocupa días enteros: no tiene hora. */
  whole: boolean;
  /** «16:00» o «Todo el día». */
  hour: string;
  /** Debajo del título: los días que toma, o el lugar. */
  detail: string | null;
  past: boolean;
  live: boolean;
  /** Importado de Google: solo lectura. */
  google: boolean;
  /** El color del modo (`--c`) y su tinte (`--t`); sin modo, los de la tinta. */
  style: CSSProperties;
};

export function describeEvent(event: DayEvent, now: Date): EventView {
  const whole = isSpanning(event);
  const past = event.end <= now;
  return {
    whole,
    hour: whole ? "Todo el día" : hhmm(event.start),
    detail: whole ? spanLabel(event) : event.location,
    past,
    live: !whole && !past && event.start <= now,
    google: isGoogleEvent(event.master),
    style: {
      "--c": event.mode ? `var(--m-${event.mode})` : undefined,
      "--t": event.mode ? `var(--tint-${event.mode})` : undefined,
    } as CSSProperties,
  };
}

/** Desde cuántos minutos un hueco se cuenta como un rato libre. */
const FREE_MIN = 30;

/** «De hoy», «Del viernes» (de + el = del). */
const fromDay = (rel: string) => (rel.startsWith("el ") ? `Del ${rel.slice(3)}` : `De ${rel}`);
/** «a mañana», «al domingo» (a + el = al). */
export const toDay = (rel: string) => (rel.startsWith("el ") ? `al ${rel.slice(3)}` : `a ${rel}`);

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

/** Con quién se pisa más un rato, y cuántos minutos. Lo de días enteros no cuenta. */
export function clashAt(list: readonly DayEvent[], start: Date, end: Date): Around["clash"] {
  let clash: Around["clash"] = null;
  for (const e of timed(list)) {
    if (e.end <= start || e.start >= end) continue;
    const shared = minutes(e.start > start ? e.start : start, e.end < end ? e.end : end);
    if (!clash || shared > clash.minutes) clash = { event: e, minutes: shared };
  }
  return clash;
}

/** Lo que hay antes y después de un evento en la lista de su día. Lo de días enteros no cuenta. */
export function aroundEvent(list: readonly DayEvent[], event: DayEvent): Around {
  const others = timed(list).filter((e) => e.key !== event.key);
  let before: DayEvent | null = null;
  let after: DayEvent | null = null;
  for (const e of others) {
    if (e.end <= event.start) {
      if (!before || e.end > before.end) before = e;
    } else if (e.start >= event.end) {
      if (!after || e.start < after.start) after = e;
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
    clash: clashAt(others, event.start, event.end),
    freeBefore: freeBefore >= FREE_MIN ? freeBefore : 0,
    freeAfter: freeAfter >= FREE_MIN ? freeAfter : 0,
  };
}

/** «5 h libres», «1 h libre». */
export function freeLabel(mins: number): string {
  return `${formatDuration(mins)} ${mins === 60 ? "libre" : "libres"}`;
}

/** ¿Es la línea de la regla (y no una fecha sumada o salteada)? */
export const isRule = (line: string) => /^(RRULE:)?FREQ=/i.test(line);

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
  const rules = (event.master.recurrence ?? []).filter(isRule);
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

/** Lo que se dice de una repetición que no tiene ninguna fecha. */
export const NO_DATES = "«Hasta cuándo» queda antes de la primera fecha. Elegí un día posterior.";

/**
 * La primera fecha de una serie, o `null` si no tiene ninguna. De a tramos: una semana alcanza
 * casi siempre, y recorrer un año entero se nota.
 */
export function firstDate(
  master: AgendaEvent,
  after: Date = new Date(master.start_at),
): string | null {
  const start = new Date(Math.max(after.getTime(), Date.parse(master.start_at)));
  for (const days of [8, 62, 366, 3000]) {
    const range = { from: isoLocal(start), to: isoLocal(addDays(start, days)) };
    const [first] = expand(master, range);
    if (first) return first.start_at;
  }
  return null;
}

/**
 * La primera fecha de una regla desde `start`: «los lunes» desde un miércoles es el lunes.
 * `null` si termina antes («hasta el 14 de enero» desde febrero). Con `after`, la primera que
 * todavía no pasó.
 */
export function firstOfRule(
  rule: string,
  start: Date,
  allDay: boolean,
  after: Date = start,
): Date | null {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  const first = firstDate(
    {
      id: "",
      title: "",
      start_at: isoLocal(start),
      duration_min: 1,
      mode: null,
      status: "confirmed",
      location: null,
      time_zone: timeZone,
      all_day: allDay,
      recurrence: [rule],
    },
    after,
  );
  return first ? new Date(first) : null;
}

/** La línea que saltea esta fecha de su serie. De día completo, el día; si no, el instante. */
export function skipLine(event: DayEvent): string {
  if (event.allDay) {
    return `EXDATE;VALUE=DATE:${isoLocal(event.start).slice(0, 10).replaceAll("-", "")}`;
  }
  return `EXDATE:${event.start.toISOString().replace(/[-:]|\.\d+/g, "")}`;
}

/** La serie sin esta fecha. */
const withoutDate = (event: DayEvent): AgendaEvent => ({
  ...event.master,
  recurrence: [...(event.master.recurrence ?? []), skipLine(event)],
});

/** ¿Tiene una fecha que empieza en `at`? Al segundo, como un `EXDATE`. */
export function hasDate(master: AgendaEvent, at: Date): boolean {
  const from = Math.floor(at.getTime() / 1000) * 1000;
  const range = {
    from: new Date(from).toISOString(),
    to: new Date(from + 1000).toISOString(),
  };
  return toDayEvents(expand(master, range)).some((e) => e.at.getTime() >= from);
}

/** ¿Es la única fecha que le queda a la serie? Sin ella, el evento no se vería más. */
export function isOnlyDate(event: DayEvent): boolean {
  // Sin final, o con fechas sumadas aparte, no se afirma: borraría más de lo que dice.
  const open = (event.master.recurrence ?? []).some((line) =>
    isRule(line) ? !/(?:UNTIL|COUNT)=/i.test(line) : /^RDATE/i.test(line),
  );
  return !open && canSkip(event) && firstDate(withoutDate(event)) === null;
}

/**
 * Las líneas a guardar, con lo que se sumó o se sacó en el medio (una fecha salteada, o
 * devuelta, desde otra pantalla). `before`: las que había al empezar; `current`: las que hay ahora.
 */
export function keepSkips(
  wanted: readonly string[],
  before: readonly string[],
  current: readonly string[],
): string[] {
  const added = current.filter((l) => !isRule(l) && !before.includes(l) && !wanted.includes(l));
  // Una fecha devuelta en el medio no se vuelve a sacar. Si ya no se repite, no se sabe.
  const returned = (l: string) =>
    current.some(isRule) && !isRule(l) && before.includes(l) && !current.includes(l);
  return [...wanted.filter((l) => !returned(l)), ...added];
}

/**
 * ¿Se puede sacar solo esta fecha? No, si la regla no se entiende (la serie se ve con su
 * primera fecha y saltearla no cambia nada).
 */
export function canSkip(event: DayEvent): boolean {
  if (!event.recurring) return false;
  const master = withoutDate(event);
  const range = { from: isoLocal(event.start), to: isoLocal(event.end) };
  return !toDayEvents(expand(master, range)).some((e) => e.key === event.key);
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
