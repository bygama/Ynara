/**
 * Lo mínimo de fechas y horas que usan las piezas del kit. Todo en hora local. Es copia de
 * lo de `features/agenda` (`nuevo/time.ts`, `nuevo/view.ts`): el kit no importa de las
 * pantallas.
 */
const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];
const pad2 = (n: number) => String(n).padStart(2, "0");

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const weekdayName = (d: Date) => DAYS[d.getDay()] ?? "";
export const monthName = (d: Date) => MONTHS[d.getMonth()] ?? "";

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** `n` días después, a las 00:00 (con el constructor local: un día de 23 o 25 h da bien). */
export const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** El mismo día `n` meses después, o el último si ese mes es más corto. */
export function addMonths(d: Date, n: number): Date {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0);
  return new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate()));
}
export const sameDay = (a: Date, b: Date) => startOfDay(a).getTime() === startOfDay(b).getTime();
/** 0 es el lunes. */
export const weekday = (d: Date) => (d.getDay() + 6) % 7;

/** Las semanas que tocan el mes de `d`, de lunes a domingo. */
export function monthWeeks(d: Date): Date[][] {
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const weeks: Date[][] = [];
  for (let day = addDays(first, -weekday(first)); day <= last; day = addDays(day, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)));
  }
  return weeks;
}

/** «5 de enero» o, si no es el año de `now`, «5 de enero de 2028». */
export function dayAndMonth(d: Date, now: Date): string {
  const text = `${d.getDate()} de ${monthName(d)}`;
  return d.getFullYear() === now.getFullYear() ? text : `${text} de ${d.getFullYear()}`;
}

/** «45 min», «1 h», «1 h 30 min». */
export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return `${Math.floor(min / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** «45», «1:30», «1 h 30», «90 min», «2,5 h», en minutos. `null` si no se entiende. */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase().replace(",", ".");
  const clock = /^(\d{1,3}):([0-5]\d)$/.exec(t);
  const words =
    /^(?:(\d+(?:\.\d+)?) ?(?:h|hs|hora|horas))?(?: ?(?:y )?(\d+) ?(?:m|min|minuto|minutos)?)?$/.exec(
      t,
    );
  const min = clock
    ? Number(clock[1]) * 60 + Number(clock[2])
    : t && words
      ? Math.round(Number(words[1] ?? 0) * 60) + Number(words[2] ?? 0)
      : 0;
  return min > 0 ? min : null;
}

/** «9:30» (lo que se ve) desde «09:30» (el valor). */
export const shortTime = (time: string) => time.replace(/^0/, "");

/** «9», «930», «9:30», «21 hs», «9 pm», como «HH:MM». `null` si no es una hora. */
export function parseTime(text: string): string | null {
  const found = /^(\d{1,2})(?:[:.h ]?([0-5]\d))? ?(?:(am|a\.m\.)|(pm|p\.m\.)|h|hs)?$/.exec(
    text.trim().toLowerCase(),
  );
  if (!found) return null;
  let hour = Number(found[1]);
  if (found[4] && hour < 12) hour += 12;
  if (found[3] && hour === 12) hour = 0;
  return hour < 24 ? `${pad2(hour)}:${found[2] ?? "00"}` : null;
}

/** La hora de `d` como «HH:MM». */
export const timeOf = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
