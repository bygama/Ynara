import type { RangeId } from "@/stores/range";

/**
 * Helpers de tiempo del panel: rangos temporales globales (24h/7d/30d/90d),
 * fechas en hora argentina y formateo numérico con `tabular-nums`
 * (regla dura del DS: todo número del panel usa cifras tabulares).
 *
 * Puro y testeable: `now` es inyectable para no mockear el reloj.
 */

/** Etiqueta corta del rango para los segmented controls. */
export const RANGE_LABEL: Record<RangeId, string> = {
  "24h": "24 horas",
  "7d": "7 días",
  "30d": "30 días",
  "90d": "90 días",
};

/** El período dentro de una frase: «en los últimos 7 días». */
export const RANGE_HUMAN: Record<RangeId, string> = {
  "24h": "las últimas 24 horas",
  "7d": "los últimos 7 días",
  "30d": "los últimos 30 días",
  "90d": "los últimos 90 días",
};

/** Cantidad de días que abarca el rango (1 para 24h). */
export const RANGE_DAYS: Record<RangeId, number> = {
  "24h": 1,
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

/** Los días de Ynara son los de Buenos Aires, mire quien mire. */
export const APP_TIMEZONE = "America/Argentina/Buenos_Aires";

const dateOptions = { day: "numeric", month: "short", timeZone: APP_TIMEZONE } as const;
const dateFmt = new Intl.DateTimeFormat("es-AR", dateOptions);
const dateYearFmt = new Intl.DateTimeFormat("es-AR", { ...dateOptions, year: "numeric" });
const yearFmt = new Intl.DateTimeFormat("es-AR", { year: "numeric", timeZone: APP_TIMEZONE });

/** Un día corto (`28 ene`), con el año si no es el actual. */
export function fmtDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  return (yearFmt.format(date) === yearFmt.format(now) ? dateFmt : dateYearFmt).format(date);
}

// ---- Formateo numérico (siempre pensado para render con `tabular-nums`) ----

const intFmt = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });
const pctFmt = new Intl.NumberFormat("es-AR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Entero con separador de miles (es-AR). */
export function fmtInt(value: number): string {
  return intFmt.format(value);
}

/** Porcentaje con 1 decimal y signo `%`. Recibe el valor ya en porcentaje. */
export function fmtPct(value: number): string {
  return `${pctFmt.format(value)}%`;
}

/** Milisegundos legibles (`3.2 ms`). */
export function fmtMs(value: number): string {
  return `${pctFmt.format(value)} ms`;
}

/** Minutos legibles (`12 min`). */
export function fmtMin(value: number): string {
  return `${Math.round(value)} min`;
}

/** Delta con signo y 1 decimal (`+4.2%` / `-1.0%` / `0%`). */
export function fmtDelta(pct: number): string {
  if (pct === 0) return "0%";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pctFmt.format(pct)}%`;
}
