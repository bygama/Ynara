/**
 * El separador de día del hilo: dice cuándo empieza otro día de la
 * conversación, callado, en el centro.
 */

const WEEKDAY = new Intl.DateTimeFormat("es-AR", { weekday: "long" });
const DAY_MONTH = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "long" });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat("es-AR", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** El día local de un instante, como número de días (para comparar y restar). */
function localDay(time: number | Date): number {
  const d = new Date(time);
  return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000);
}

/**
 * Cómo se nombra el día de `at` visto desde `now`: «Hoy», «Ayer», el día de
 * la semana dentro de la semana («Lunes») y si no, la fecha («7 de
 * diciembre», con el año si es otro).
 */
export function dayLabel(at: number, now: Date): string {
  const days = localDay(now) - localDay(at);
  if (days === 0) return "Hoy";
  if (days === 1) return "Ayer";
  if (days > 1 && days < 7) {
    const weekday = WEEKDAY.format(at);
    return weekday.charAt(0).toUpperCase() + weekday.slice(1);
  }
  return new Date(at).getFullYear() === now.getFullYear()
    ? DAY_MONTH.format(at)
    : DAY_MONTH_YEAR.format(at);
}

/**
 * Antes de qué mensajes va un separador, con su instante: donde cambia el día
 * respecto del último mensaje fechado, y arriba de todo si la conversación
 * empezó antes de hoy. Los mensajes sin fecha (guardados antes de fecharlos)
 * no cortan nada.
 */
export function dayBreaks(
  messages: readonly { id: string; at?: number | undefined }[],
  now: Date,
): Map<string, number> {
  const breaks = new Map<string, number>();
  // El primero se compara con hoy; los demás, con el anterior.
  let previous = localDay(now);
  for (const message of messages) {
    if (message.at === undefined) continue;
    const day = localDay(message.at);
    if (day !== previous) breaks.set(message.id, message.at);
    previous = day;
  }
  return breaks;
}
