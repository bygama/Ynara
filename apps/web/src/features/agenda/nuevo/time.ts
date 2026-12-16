/**
 * Fechas y horas del diseño nuevo de Hoy y Agenda (demo `ui.js` y `views.js`).
 * Todo en hora local y con `now` por parámetro, para testear sin mockear el reloj.
 * Siempre en 24 h («19 hs», «9:30 hs»): sin ambigüedad de mañana o tarde.
 */

export const MIN_MS = 60_000;
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = [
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

/** Primera letra en mayúscula. */
export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «Lun», «Mié», «Sáb»: el día en tres letras, para una columna angosta. */
export function weekdayShort(d: Date): string {
  return capitalize(weekdayName(d).slice(0, 3));
}

/** «14 al 20 de diciembre» o «28 de diciembre al 3 de enero» (de `a` a `b`, los dos incluidos). */
export function daysRange(a: Date, b: Date): string {
  const first =
    a.getMonth() === b.getMonth() ? String(a.getDate()) : `${a.getDate()} de ${monthName(a)}`;
  return `${first} al ${b.getDate()} de ${monthName(b)}`;
}

/**
 * El día de calendario de un instante en el huso `timeZone`, como las 00:00 locales de ese
 * día. Un evento de día completo se guarda a las 00:00 del huso de su calendario: leído en
 * otro huso, el instante cae el día anterior o el mismo a otra hora, pero la fecha es esa.
 * Sin huso (o con uno que el navegador no conoce), la fecha local del instante.
 */
export function dateInZone(iso: string, timeZone?: string | null): Date {
  const at = new Date(iso);
  if (!timeZone) return startOfDay(at);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const num = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const date = new Date(num("year"), num("month") - 1, num("day"));
    return Number.isNaN(date.getTime()) ? startOfDay(at) : date;
  } catch {
    return startOfDay(at);
  }
}

/** Las 00:00 locales del día de `d`. */
export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** `d` más `n` días, a las 00:00 locales (con el constructor local: los días de 23 o 25 h dan bien). */
export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Días de calendario entre `b` y `a` (`a - b`): 1 si `a` es mañana respecto de `b`. */
export function dayDiff(a: Date, b: Date): number {
  return Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / 86_400_000);
}

/** «09:30». */
export function hhmm(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** «9» o «9:30»: la hora corta de una frase («libre hasta las 9»). */
export function shortHour(d: Date): string {
  return d.getMinutes() ? `${d.getHours()}:${pad2(d.getMinutes())}` : String(d.getHours());
}

export function weekdayName(d: Date): string {
  return DIAS[d.getDay()] ?? "";
}

export function monthName(d: Date): string {
  return MESES[d.getMonth()] ?? "";
}

/** «hoy», «mañana», «ayer», «el viernes» (esta semana) o «el 28 de diciembre». */
export function relativeDay(d: Date, now: Date): string {
  const n = dayDiff(d, now);
  if (n === 0) return "hoy";
  if (n === 1) return "mañana";
  if (n === -1) return "ayer";
  if (n > 1 && n < 7) return `el ${weekdayName(d)}`;
  return `el ${d.getDate()} de ${monthName(d)}`;
}

/** «mañana 19 hs», «hoy 9:30 hs». */
export function formatWhen(d: Date, now: Date): string {
  return `${relativeDay(d, now)} ${shortHour(d)} hs`;
}

/** «en 5 min», «en 1 h», «en 2 h 15 min» (desde `now` hasta `at`). */
export function timeUntil(at: Date, now: Date): string {
  const m = Math.round((at.getTime() - now.getTime()) / MIN_MS);
  if (m < 60) return `en ${Math.max(m, 1)} min`;
  const hs = Math.floor(m / 60);
  const r = m % 60;
  return r ? `en ${hs} h ${r} min` : `en ${hs} h`;
}

/** La cuenta regresiva de «Lo próximo»: «en 45 min» hoy; «mañana 10 hs» otro día. */
export function countdown(at: Date, now: Date): string {
  return dayDiff(at, now) === 0 ? timeUntil(at, now) : formatWhen(at, now);
}

/** «45 min», «1 h», «1 h 30 min». */
export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`;
  const r = min % 60;
  return `${Math.floor(min / 60)} h${r ? ` ${r} min` : ""}`;
}

/** «Domingo 13 de diciembre». */
export function longDate(d: Date): string {
  return capitalize(`${weekdayName(d)} ${d.getDate()} de ${monthName(d)}`);
}

/** ISO con el huso local (`2026-12-13T09:00:00-03:00`): lo que pide el backend. */
export function isoLocal(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
  );
}

/** Valor de un `<input type="datetime-local">` («2026-12-13T19:00»). */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${hhmm(d)}`;
}
