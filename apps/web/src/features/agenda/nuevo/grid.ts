import { type ColumnPlacement, layoutColumns } from "@ynara/core/features/agenda";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { gridHeight, gridTop, hourBounds, toLayoutInterval } from "../format";
import { coversDay, type DayEvent, type DayReminder, isSpanning, lastDay, onDay } from "./day";
import { addDays, dayDiff, MIN_MS } from "./time";

/**
 * La geometría de las grillas de Semana y Mes (DESIGN.md §8), sin píxeles: horas y
 * columnas. La cuenta la hacen los helpers de `../format` y `layoutColumns` de core, que
 * trabajan sobre un `AgendaEvent`; acá cada ocurrencia se les pasa con su propia fecha
 * (una serie repite el `id` y la fecha del evento madre es la de su primera vez).
 */

/** Un evento con hora en la columna de un día: dónde arranca, cuánto dura y con quién comparte el ancho. */
export type DayBlock = {
  event: DayEvent;
  /** Horas desde las 00:00 del día (10:30 → 10,5). */
  from: number;
  /** Duración en horas, recortada al día. */
  len: number;
  lane: ColumnPlacement;
};

/** La parte de `event` que cae en `day`, con la forma que piden los helpers de la grilla. */
function slice(event: DayEvent, day: Date): AgendaEvent {
  const start = Math.max(event.start.getTime(), day.getTime());
  const end = Math.min(event.end.getTime(), addDays(day, 1).getTime());
  return {
    ...event.master,
    id: event.key,
    start_at: new Date(start).toISOString(),
    duration_min: Math.max(1, Math.round((end - start) / MIN_MS)),
  };
}

/**
 * Los bloques de un día: lo que tiene hora y lo toca (también la cola de uno que cruzó
 * la medianoche), en orden. Los que se pisan se reparten el ancho. Lo de días enteros va
 * aparte, arriba (`weekBars`).
 */
export function dayBlocks(events: readonly DayEvent[], day: Date): DayBlock[] {
  const next = addDays(day, 1);
  // Los recordatorios llegan detrás de los eventos: sin ordenar, la lista del celular y el
  // lector los dirían después de algo más tarde.
  const touching = events
    .filter((e) => !isSpanning(e) && e.start < next && e.end > day)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const slices = touching.map((e) => slice(e, day));
  const lanes = layoutColumns(slices.map(toLayoutInterval));
  return touching.map((event, i) => {
    const part = slices[i] as AgendaEvent;
    return {
      event,
      from: gridTop(part, 0, 1),
      len: gridHeight(part, 1, 0),
      lane: lanes.get(part.id) ?? { col: 0, cols: 1 },
    };
  });
}

/**
 * Cuántos renglones de letra chica entran en un bloque de la semana de `len` horas: una
 * hora mide 3,25 rem y un renglón 1 rem, menos 4 px de relleno y aire (¼ rem). Media
 * hora, uno; tres cuartos, dos; una hora, tres.
 */
export function blockRows(len: number): number {
  return Math.max(1, Math.floor(len * 3.25 - 0.25 + 1e-6));
}

/**
 * La primera hora que conviene tener a la vista en la semana: las 7, o antes si algo
 * arranca más temprano.
 */
export function firstHour(events: readonly DayEvent[], days: readonly Date[]): number {
  const slices = days.flatMap((day) =>
    events.filter((e) => !isSpanning(e) && dayDiff(e.start, day) === 0).map((e) => slice(e, day)),
  );
  return hourBounds(slices, [...days], 7, 22).minH;
}

/** Una barra de la fila «Todo el día» de la semana. */
export type WeekBar = {
  event: DayEvent;
  /** Primera columna que ocupa (0 = lunes) y cuántas. */
  col: number;
  span: number;
  /** Renglón dentro de la fila: los que se pisan se apilan. */
  row: number;
  /** Viene de la semana anterior o sigue en la próxima. */
  before: boolean;
  after: boolean;
};

/**
 * Lo de días enteros de una semana, como barras que van de su primer a su último día
 * (recortadas a la semana), apiladas sin pisarse.
 */
export function weekBars(events: readonly DayEvent[], days: readonly Date[]): WeekBar[] {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return [];
  const rows: number[] = [];
  return events
    .filter((e) => isSpanning(e) && days.some((d) => coversDay(e, d)))
    .sort((a, b) => a.start.getTime() - b.start.getTime() || b.end.getTime() - a.end.getTime())
    .map((event) => {
      const col = Math.max(0, dayDiff(event.start, first));
      const end = Math.min(days.length - 1, dayDiff(lastDay(event), first));
      let row = rows.findIndex((taken) => taken < col);
      if (row === -1) row = rows.length;
      rows[row] = end;
      return {
        event,
        col,
        span: end - col + 1,
        row,
        before: dayDiff(event.start, first) < 0,
        after: dayDiff(lastDay(event), last) > 0,
      };
    });
}

/**
 * Cuántos renglones tiene una celda del mes antes de medirla (y en el celular, que
 * muestra puntos). Con más eventos, el último renglón es «+N más».
 */
export const MONTH_ROWS = 3;

/**
 * Cuántos renglones entran en una fila del mes de `rowPx` de alto: el número del día
 * (24 px y el relleno de la celda, 4 arriba y 4 abajo) y renglones de 24 px con 2 de
 * aire. Al menos uno: si no entra, la fila crece y el panel scrollea.
 */
export function monthRows(rowPx: number): number {
  return Math.max(1, Math.floor((rowPx - 32) / 26));
}

/**
 * Lo de un día en la celda del mes: lo de días enteros primero y los recordatorios al final. Entran hasta `rows`
 * renglones; si hay más, uno menos y `more` cuenta el resto.
 */
export function monthCell(
  events: readonly DayEvent[],
  day: Date,
  rows = MONTH_ROWS,
  reminders: readonly DayReminder[] = [],
): { all: (DayEvent | DayReminder)[]; shown: (DayEvent | DayReminder)[]; more: number } {
  const all = [...onDay(events, day), ...onDay(reminders, day)];
  const shown = all.length > rows ? all.slice(0, rows - 1) : all;
  return { all, shown, more: all.length - shown.length };
}
