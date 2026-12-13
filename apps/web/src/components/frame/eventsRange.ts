import type { EventsRange } from "@ynara/core/features/agenda";
import { addDays, isoLocal, startOfDay } from "@/features/agenda/nuevo/time";

/**
 * El rango con que el marco le pide eventos al backend. Sin rango, `GET
 * /v1/events` devuelve los 100 más viejos y con muchos eventos los próximos
 * quedan afuera. Va de la medianoche de hace `back` días a la de dentro de
 * `ahead` días: redondeado al día, porque el rango es parte de la clave del
 * cache (un `new Date()` en cada render sería un pedido por render).
 */
export function eventsRangeAround(now: Date, back: number, ahead: number): EventsRange {
  const today = startOfDay(now);
  return { from: isoLocal(addDays(today, -back)), to: isoLocal(addDays(today, ahead)) };
}

/**
 * La fecha local de `now` (`2026-12-13`): la clave con que se memoiza el rango,
 * así se renueva al cruzar la medianoche y es estable durante el día.
 */
export function localDayKey(now: Date): string {
  return isoLocal(now).slice(0, 10);
}

/** El rango de `eventsRangeAround` para el día `dayKey` (de `localDayKey`). */
export function eventsRangeForDay(dayKey: string, back: number, ahead: number): EventsRange {
  return eventsRangeAround(new Date(`${dayKey}T12:00:00`), back, ahead);
}

/** Lo que busca la paleta: el último mes y los próximos tres. */
export const PALETTE_EVENTS_BACK_DAYS = 30;
export const PALETTE_EVENTS_AHEAD_DAYS = 90;

/** Lo que cuenta «por venir» del abanico «Lo que guardo»: las próximas dos semanas. */
export const UPCOMING_DAYS = 14;
