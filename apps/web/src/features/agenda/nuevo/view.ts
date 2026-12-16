import { monthGridDays, startOfWeek } from "../format";
import { addDays, capitalize, daysRange, monthName, weekdayName } from "./time";

/**
 * Las vistas de la Agenda (DESIGN.md §8): el mismo calendario en tres escalas. «Día» es
 * la de entrada (la tira y el hilo); «Semana» y «Mes» van en grilla. La vista viaja en
 * la URL (`/agenda?vista=semana`); sin parámetro es Día.
 */
export type AgendaView = "dia" | "semana" | "mes";

export const VIEW_PARAM = "vista";
export const VIEW_OPTIONS: readonly { value: AgendaView; label: string }[] = [
  { value: "dia", label: "Día" },
  { value: "semana", label: "Semana" },
  { value: "mes", label: "Mes" },
];

/** Cuántos días trae la vista Día de una vez: la semana a la vista y dos más (lo que viene). */
export const RANGE_DAYS = 21;
/** La tira de Día va de a siete desde hoy (no de lunes a domingo). */
export const weekOf = (i: number) => Math.floor(i / 7) * 7;

/** Lo que dice `?vista=`: cualquier otra cosa (o nada) es Día. */
export function parseView(raw: string | null): AgendaView {
  return raw === "semana" || raw === "mes" ? raw : "dia";
}

/** La dirección de la Agenda en una vista, con el evento abierto si lo hay. Día no lleva parámetro. */
export function agendaHref(pathname: string, view: AgendaView, eventId?: string | null): string {
  const params = new URLSearchParams();
  if (view !== "dia") params.set(VIEW_PARAM, view);
  if (eventId) params.set("evento", eventId);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Lunes y domingo de la semana de `sel`. */
export function weekEnds(sel: Date): [Date, Date] {
  const monday = startOfWeek(sel);
  return [monday, addDays(monday, 6)];
}

/**
 * Una unidad de la vista hacia atrás o adelante: una semana en Día y Semana, un mes en
 * Mes (el mismo número de día; si el mes no lo tiene, su último día).
 */
export function shiftSel(view: AgendaView, sel: Date, dir: -1 | 1): Date {
  if (view !== "mes") return addDays(sel, 7 * dir);
  const first = new Date(sel.getFullYear(), sel.getMonth() + dir, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(sel.getDate(), last));
}

/** ¿Hoy está a la vista? (El día elegido, su semana de lunes a domingo o su mes.) */
export function showsToday(view: AgendaView, sel: Date, today: Date): boolean {
  if (view === "mes") {
    return sel.getFullYear() === today.getFullYear() && sel.getMonth() === today.getMonth();
  }
  if (view === "semana") return startOfWeek(sel).getTime() === startOfWeek(today).getTime();
  return sel.getTime() === today.getTime();
}

/**
 * El título dice lo que se ve: «Martes 15», «14 al 20 de diciembre», «Diciembre 2026».
 * La semana suma el año solo si no es el de hoy.
 */
export function viewTitle(view: AgendaView, sel: Date, today: Date): string {
  if (view === "mes") return `${capitalize(monthName(sel))} ${sel.getFullYear()}`;
  if (view === "semana") {
    const [a, b] = weekEnds(sel);
    const year = b.getFullYear() === today.getFullYear() ? "" : ` de ${b.getFullYear()}`;
    return `${daysRange(a, b)}${year}`;
  }
  return `${capitalize(weekdayName(sel))} ${sel.getDate()}`;
}

/**
 * El título como se ve. Una semana que cruza de mes o lleva el año va con los meses
 * cortos («28 dic al 3 ene 2027», con espacio duro entre el día y el mes): entera serían tres o cuatro renglones en el celular y
 * dos en el marco, y la tira saltaría. El lector de pantalla oye `viewTitle`, entero.
 */
export function viewTitleShort(view: AgendaView, sel: Date, today: Date): string {
  if (view !== "semana") return viewTitle(view, sel, today);
  const [a, b] = weekEnds(sel);
  const otherYear = b.getFullYear() !== today.getFullYear();
  if (a.getMonth() === b.getMonth() && !otherYear) return viewTitle(view, sel, today);
  // Día y mes van juntos (espacio duro): el renglón no corta entre «3» y «ene».
  const dm = (d: Date) => `${d.getDate()}\u00a0${monthName(d).slice(0, 3)}`;
  const first = a.getMonth() === b.getMonth() ? `${a.getDate()}` : dm(a);
  return `${first} al ${dm(b)}${otherYear ? ` ${b.getFullYear()}` : ""}`;
}

/** Lo que dicen las flechas: mueven una semana o un mes. */
export function stepLabels(view: AgendaView): { prev: string; next: string } {
  return view === "mes"
    ? { prev: "Mes anterior", next: "Mes siguiente" }
    : { prev: "Semana anterior", next: "Semana siguiente" };
}

/**
 * Las semanas del mes de `sel`, de lunes a domingo: solo las que tocan el mes (cuatro,
 * cinco o seis). Ninguna fila entera del mes de al lado.
 */
export function monthWeeks(sel: Date): Date[][] {
  const days = monthGridDays(sel);
  return Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)).filter(
    (week) => week.some((d) => d.getMonth() === sel.getMonth()),
  );
}

/**
 * El rango que pide cada vista, desde las 00:00 de `from`: Día, tres semanas desde la
 * de la tira; Semana, su lunes y dos semanas más (lo que viene); Mes, las semanas de la
 * grilla. Mientras el día elegido no salga de su semana o de su mes, el rango no cambia.
 */
export function viewRange(
  view: AgendaView,
  today: Date,
  day: number,
): { from: Date; days: number } {
  const sel = addDays(today, day);
  if (view === "mes") {
    const weeks = monthWeeks(sel);
    return { from: weeks[0]?.[0] ?? sel, days: weeks.length * 7 };
  }
  if (view === "semana") return { from: startOfWeek(sel), days: RANGE_DAYS };
  return { from: addDays(today, weekOf(day)), days: RANGE_DAYS };
}
