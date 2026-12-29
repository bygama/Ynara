"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import {
  addDays,
  addMonths,
  capitalize,
  dayAndMonth,
  monthName,
  monthWeeks,
  sameDay,
  startOfDay,
  weekday,
  weekdayName,
} from "./dates";
import { KitIcon } from "./KitIcon";

export type CalendarPickerProps = {
  /** El día elegido, en hora local. */
  value: Date | null;
  onChange: (day: Date) => void;
  /** Cuántas cosas hay agendadas ese día: se marca con un punto y se dice en el nombre. */
  busy?: (day: Date) => number;
  /** Antes de este día no se puede elegir. */
  min?: Date;
  /** El primer día del mes a la vista, cuando cambia (para traer lo agendado). */
  onMonthChange?: (first: Date) => void;
  now?: Date;
  className?: string;
};

/**
 * Mes chico para elegir un día. Una sola parada de Tab: las flechas mueven el día, Inicio
 * y Fin van al lunes y al domingo, Re Pág y Av Pág cambian de mes, y Enter elige.
 */
export function CalendarPicker({
  value,
  onChange,
  busy,
  min,
  onMonthChange,
  now = new Date(),
  className,
}: CalendarPickerProps) {
  const titleId = useId();
  const grid = useRef<HTMLTableElement>(null);
  const today = startOfDay(now);
  const [cursor, setCursor] = useState(() => startOfDay(value ?? now));
  const [seen, setSeen] = useState(value?.getTime());
  // Si el valor cambia desde afuera, el mes a la vista lo sigue.
  if (seen !== value?.getTime()) {
    setSeen(value?.getTime());
    if (value) setCursor(startOfDay(value));
  }
  const weeks = monthWeeks(cursor);
  const tooEarly = (d: Date) => min !== undefined && d < startOfDay(min);

  const month = new Date(cursor.getFullYear(), cursor.getMonth(), 1).getTime();
  const shownMonth = useRef(month);
  useEffect(() => {
    if (shownMonth.current === month) return;
    shownMonth.current = month;
    onMonthChange?.(new Date(month));
  }, [month, onMonthChange]);

  // El foco sigue al día que eligieron las flechas, también cuando el mes cambió.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus();
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const to: Record<string, () => Date> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -weekday(cursor)),
      End: () => addDays(cursor, 6 - weekday(cursor)),
      PageUp: () => addMonths(cursor, -1),
      PageDown: () => addMonths(cursor, 1),
    };
    const next = to[event.key]?.();
    if (!next) return;
    event.preventDefault();
    moved.current = true;
    setCursor(next);
  };

  return (
    <div className={cn("y-cal", className)}>
      <div className="y-cal-head">
        <button
          type="button"
          className="y-icon-btn"
          aria-label="Mes anterior"
          onClick={() => setCursor(addMonths(cursor, -1))}
        >
          <KitIcon name="atras" size={18} />
        </button>
        <span id={titleId} aria-live="polite">
          {capitalize(monthName(cursor))} {cursor.getFullYear()}
        </span>
        <button
          type="button"
          className="y-icon-btn is-next"
          aria-label="Mes siguiente"
          onClick={() => setCursor(addMonths(cursor, 1))}
        >
          <KitIcon name="atras" size={18} />
        </button>
      </div>
      <table
        ref={grid}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: un calendario es un `grid` (patrón ARIA) sobre una tabla de verdad, que le da filas y cabeceras.
        role="grid"
        aria-labelledby={titleId}
      >
        <thead>
          <tr>
            {weeks[0]?.map((d) => (
              <th key={d.getDay()} scope="col" abbr={weekdayName(d)}>
                {capitalize(weekdayName(d).slice(0, 2))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]?.getTime()}>
              {week.map((d) => {
                const count = busy?.(d) ?? 0;
                const chosen = value !== null && sameDay(d, value);
                const off = tooEarly(d);
                return (
                  // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: la celda de un `grid`, para poder decir cuál está elegida.
                  // biome-ignore lint/a11y/useFocusableInteractive: el foco va al botón de adentro.
                  <td key={d.getTime()} role="gridcell" aria-selected={chosen}>
                    <button
                      type="button"
                      className={cn(
                        "y-cal-day y-press",
                        d.getMonth() !== cursor.getMonth() && "is-out",
                        chosen && "is-chosen",
                      )}
                      tabIndex={sameDay(d, cursor) ? 0 : -1}
                      data-autofocus={sameDay(d, cursor) ? "" : undefined}
                      aria-current={sameDay(d, today) ? "date" : undefined}
                      aria-disabled={off || undefined}
                      aria-label={`${capitalize(weekdayName(d))} ${dayAndMonth(d, now)}${
                        count
                          ? `, ${count} ${count === 1 ? "cosa agendada" : "cosas agendadas"}`
                          : ""
                      }`}
                      onClick={() => {
                        if (off) return;
                        setCursor(d);
                        onChange(d);
                      }}
                      onKeyDown={onKeyDown}
                    >
                      {d.getDate()}
                      {count ? <i aria-hidden /> : null}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
