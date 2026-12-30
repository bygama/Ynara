"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { MenuEntry } from "@/components/kit/Menu";
import { cn } from "@/lib/cn";
import { type DayEvent, type DayReminder, onDay, plural, reminderKey } from "./day";
import { EventItem, type OpenEvent } from "./EventItem";
import { describeEvent } from "./eventView";
import { MONTH_ROWS, monthCell, monthRows } from "./grid";
import { addDays, capitalize, longDate, monthName, weekdayName, weekdayShort } from "./time";
import { useFillHeight } from "./useFillHeight";
import { monthWeeks, shiftSel } from "./view";

type Props = {
  /** El día elegido: el mes es el suyo, y es el día que entra en el orden de tabulación. */
  sel: Date;
  /** Las 00:00 de hoy. */
  today: Date;
  now: Date;
  events: readonly DayEvent[];
  reminders: readonly DayReminder[];
  /** Primera carga: la grilla con renglones vacíos donde irían los eventos. */
  loading?: boolean;
  onOpenEvent: OpenEvent;
  actionsFor: (event: DayEvent) => MenuEntry[];
  onOpenReminder: (reminder: DayReminder) => void;
  /** En el celular tocar un día lo elige (lo suyo va debajo de la grilla): se ve cuál es. */
  picking?: boolean;
  /** Tocar un día (o Enter) lo abre en la vista Día. */
  onOpenDay: (day: Date) => void;
  /** Las flechas mueven el día elegido; si sale del mes, el mes lo sigue. */
  onMove: (day: Date) => void;
};

/** «2 eventos, 1 recordatorio», o nada. */
const countLabel = (events: number, reminders: number) =>
  [
    events ? plural(events, "evento", "eventos") : null,
    reminders ? plural(reminders, "recordatorio", "recordatorios") : null,
  ].filter(Boolean);

/**
 * El mes en grilla (DESIGN.md §8): las semanas que tocan el mes (cuatro a seis), de lunes
 * a domingo, con filetes finos entre celdas. En el marco las filas se reparten el alto
 * que queda hasta el velo del campo global, y cada día muestra los renglones que entran
 * en la suya (el nodo del modo y el título; lo de días enteros, primero y teñido) y
 * «+N más». En el celular, puntos en vez de renglones: el detalle está a un toque, en la
 * vista Día. Al abrir, la semana de hoy queda a la vista.
 *
 * Es un `grid`: una sola parada de Tab en el día elegido; las flechas lo mueven (Inicio
 * y Fin, al lunes y al domingo; Re Pág y Av Pág, de mes) y Enter abre ese día. Los
 * eventos de la celda se tocan con el puntero; con teclado se llega por la vista Día.
 */
export function MonthGrid({
  sel,
  today,
  now,
  events,
  reminders,
  loading,
  onOpenEvent,
  actionsFor,
  onOpenReminder,
  picking,
  onOpenDay,
  onMove,
}: Props) {
  const gridRef = useRef<HTMLTableElement>(null);
  const weeks = monthWeeks(sel);

  // El alto de una fila: lo que queda hasta el velo, menos la cabecera, entre las semanas.
  const fill = useFillHeight(gridRef);
  const [headPx, setHeadPx] = useState(0);
  useLayoutEffect(() => {
    setHeadPx(gridRef.current?.tHead?.offsetHeight ?? 0);
  });
  const rowPx = fill === null ? null : Math.floor((fill - headPx) / weeks.length);
  const rows = rowPx === null ? MONTH_ROWS : monthRows(rowPx);

  // Al abrir, la semana de hoy a la vista (si no entra entera, scrollea el panel).
  const todayTime = today.getTime();
  useEffect(() => {
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-day="${todayTime}"]`)
      ?.closest("tr")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [todayTime]);

  // El foco sigue al día que eligieron las flechas, también cuando el mes cambió.
  const pending = useRef<number | null>(null);
  useEffect(() => {
    if (pending.current === null) return;
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-day="${pending.current}"]`)
      ?.focus({ preventScroll: false });
    pending.current = null;
  });
  const onKeyDown = (day: Date) => (ev: KeyboardEvent<HTMLButtonElement>) => {
    const weekday = (day.getDay() + 6) % 7; // 0 = lunes
    let target: Date | null = null;
    if (ev.key === "ArrowLeft") target = addDays(day, -1);
    else if (ev.key === "ArrowRight") target = addDays(day, 1);
    else if (ev.key === "ArrowUp") target = addDays(day, -7);
    else if (ev.key === "ArrowDown") target = addDays(day, 7);
    else if (ev.key === "Home") target = addDays(day, -weekday);
    else if (ev.key === "End") target = addDays(day, 6 - weekday);
    else if (ev.key === "PageUp") target = shiftSel("mes", day, -1);
    else if (ev.key === "PageDown") target = shiftSel("mes", day, 1);
    if (!target) return;
    ev.preventDefault();
    pending.current = target.getTime();
    onMove(target);
  };

  return (
    <table
      ref={gridRef}
      className="y-agenda-mo"
      style={rowPx === null ? undefined : ({ "--mo-row": `${rowPx}px` } as CSSProperties)}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: un calendario es un `grid` (patrón ARIA: una parada de Tab y flechas) sobre una tabla de verdad, que le da filas, celdas y cabeceras.
      role="grid"
      aria-label={`${capitalize(monthName(sel))} ${sel.getFullYear()}`}
      aria-busy={loading || undefined}
    >
      <thead>
        <tr>
          {(weeks[0] ?? []).map((d) => (
            <th key={d.getDay()} scope="col" abbr={weekdayName(d)}>
              {weekdayShort(d)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week, w) => (
          <tr key={week[0]?.getTime() ?? w}>
            {week.map((d, i) => {
              const { all, shown, more } = monthCell(events, d, rows, reminders);
              const count = countLabel(onDay(events, d).length, onDay(reminders, d).length);
              const isToday = d.getTime() === today.getTime();
              const ghost = loading && (w * 7 + i) % 3 === 0;
              return (
                <td
                  key={d.getTime()}
                  className={cn(
                    "y-agenda-mo-cell",
                    d.getMonth() !== sel.getMonth() && "is-out",
                    isToday && "is-today",
                  )}
                >
                  <button
                    type="button"
                    className="y-agenda-mo-day y-press"
                    data-day={d.getTime()}
                    tabIndex={d.getTime() === sel.getTime() ? 0 : -1}
                    aria-current={isToday ? "date" : undefined}
                    aria-pressed={picking ? d.getTime() === sel.getTime() : undefined}
                    aria-label={[longDate(d), ...count].join(", ")}
                    onClick={() => onOpenDay(d)}
                    onKeyDown={onKeyDown(d)}
                  >
                    <b aria-hidden>{d.getDate()}</b>
                    {all.length ? (
                      <span className="y-agenda-mo-dots" aria-hidden>
                        {all.slice(0, 3).map((e) => (
                          <i
                            key={"key" in e ? e.key : reminderKey(e)}
                            style={"key" in e ? describeEvent(e, now).style : undefined}
                          />
                        ))}
                      </span>
                    ) : null}
                  </button>
                  {shown.length || more ? (
                    <ul className="y-agenda-mo-list">
                      {shown.map((e) =>
                        "key" in e ? (
                          <li key={e.key}>
                            <EventItem
                              event={e}
                              now={now}
                              size="min"
                              onOpen={onOpenEvent}
                              actions={actionsFor(e)}
                            />
                          </li>
                        ) : (
                          <li key={reminderKey(e)}>
                            <button
                              type="button"
                              className={cn("y-agenda-mo-ev is-rem", e.done && "is-done")}
                              tabIndex={-1}
                              onClick={() => onOpenReminder(e)}
                            >
                              <i aria-hidden />
                              <span>
                                {e.text}
                                <span className="sr-only">, recordatorio</span>
                              </span>
                            </button>
                          </li>
                        ),
                      )}
                      {more > 0 ? (
                        <li>
                          <button
                            type="button"
                            className="y-agenda-mo-more"
                            tabIndex={-1}
                            aria-label={`${shown.length ? `${more} más` : count.join(" y ")} el ${longDate(d).toLowerCase()}`}
                            onClick={() => onOpenDay(d)}
                          >
                            {/* Sin nada arriba, «+2 más» no dice de qué: «2 eventos». */}
                            {shown.length ? `+${more} más` : count.join(" y ")}
                          </button>
                        </li>
                      ) : null}
                    </ul>
                  ) : ghost ? (
                    <i className="y-skel y-agenda-skel" aria-hidden />
                  ) : null}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
