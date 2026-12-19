/**
 * La repetición de un recordatorio, dicha para leer: «todos los días», «de lunes a
 * viernes», «el 5 de cada mes». Sale de la `RRULE` que manda el backend (ADR-042 D4b);
 * lo que no tiene una forma corta dice «se repite».
 */
const DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const PLURAL = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábados", "domingos"];

const andList = new Intl.ListFormat("es", { type: "conjunction" });

function weekdays(byDay: string): string | null {
  const days = DAYS.filter((d) => byDay.split(",").includes(d));
  // Con ordinal («1MO», el primer lunes) no es una lista de días.
  if (days.length !== byDay.split(",").length) return null;
  if (days.length === 7) return "todos los días";
  if (days.join() === "MO,TU,WE,TH,FR") return "de lunes a viernes";
  if (days.join() === "SA,SU") return "los fines de semana";
  return `los ${andList.format(days.map((d) => PLURAL[DAYS.indexOf(d)] ?? d))}`;
}

/** Hasta cuándo se repite (`UNTIL`), o `null` si no tiene fin. Una fecha sola incluye ese día. */
export function repeatUntil(rule: string): Date | null {
  const found = /UNTIL=(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?/i.exec(rule);
  if (!found) return null;
  const [y, m, d, hh, mm, ss] = found.slice(1, 7).map(Number) as number[];
  if (y === undefined || m === undefined || d === undefined) return null;
  if (found[4] === undefined) return new Date(y, m - 1, d, 23, 59, 59);
  return found[7] ? new Date(Date.UTC(y, m - 1, d, hh, mm, ss)) : new Date(y, m - 1, d, hh, mm, ss);
}

export function repeatLabel(rule: string): string {
  const parts = new Map(
    rule
      .replace(/^RRULE:/i, "")
      .split(";")
      .map((part) => part.split("=") as [string, string]),
  );
  const every = Number(parts.get("INTERVAL") ?? 1);
  const byDay = parts.get("BYDAY");
  const monthDay = parts.get("BYMONTHDAY");
  const other = "se repite";
  const freq = parts.get("FREQ");
  if (freq === "YEARLY") {
    const several = /,/.test(`${parts.get("BYMONTH") ?? ""}${monthDay ?? ""}`);
    // «El día 5» sin mes es el 5 de todos los meses (RFC 5545).
    if (byDay || several || (monthDay && !parts.has("BYMONTH"))) return other;
    return every === 1 ? "una vez por año" : `cada ${every} años`;
  }
  if (parts.has("BYMONTH")) return other;
  switch (freq) {
    case "DAILY":
      if (monthDay) return other;
      if (every > 1) return `cada ${every} días`;
      return byDay ? (weekdays(byDay) ?? other) : "todos los días";
    case "WEEKLY":
      if (every > 1) return `cada ${every} semanas`;
      return byDay ? (weekdays(byDay) ?? other) : "todas las semanas";
    case "MONTHLY":
      if (every > 1) return `cada ${every} meses`;
      // «1MO» es el primer lunes del mes; «MO», todos los lunes.
      if (byDay) return !monthDay && /^-?\d[A-Z]{2}$/.test(byDay) ? "una vez por mes" : other;
      if (!monthDay) return "todos los meses";
      if (monthDay === "-1") return "el último día del mes";
      return /^\d+$/.test(monthDay) ? `el ${Number(monthDay)} de cada mes` : other;
    default:
      return other;
  }
}
