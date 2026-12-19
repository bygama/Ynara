"use client";

import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { cn } from "@/lib/cn";
import {
  type DayEvent,
  type DayReminder,
  isGoogleEvent,
  isSpanning,
  reminderKey,
  spanLabel,
} from "./day";
import { capitalize, dayDiff, hhmm } from "./time";

type Props = {
  events: readonly DayEvent[];
  reminders: readonly DayReminder[];
  now: Date;
  /** Lo que dice el «Ahora» (el diamante donde cae este momento). Sin esto, no hay «Ahora». */
  here?: ReactNode;
  onOpenEvent: (event: DayEvent) => void;
  /** El círculo: lo da por hecho o lo reabre. */
  onToggleReminder: (reminder: DayReminder) => void;
  /** El texto: abre su hoja. */
  onOpenReminder: (reminder: DayReminder) => void;
  /** Se teje al entrar (solo la primera vez que se ve la pantalla). */
  weave?: boolean;
  label: string;
};

const ReminderTime = ({ reminder: r }: { reminder: DayReminder }) => (
  <time dateTime={r.at.toISOString()}>{hhmm(r.at)}</time>
);

const ReminderWhat = ({ reminder: r }: { reminder: DayReminder }) => (
  <span className="y-agenda-what">
    <span className="y-agenda-knot-title">{r.text}</span>
    <span>{r.repeats ? capitalize(r.repeats) : "Recordatorio"}</span>
  </span>
);

/** Lo que tarda en tejerse el hilo entero, con el escalonado de todas sus filas. */
const WEAVE_MS = 1500;

const doneLabel = (r: DayReminder, now: Date) =>
  !r.repeats ? "Hecho" : dayDiff(r.at, now) === 0 ? "Hecho por hoy" : "Hecho ese día";

type Row = { at: number; key: string; className: string; mode?: string | null; content: ReactNode };

/**
 * El hilo (DESIGN.md §8, demo `views.js → hilo`): el día como un vínculo vertical
 * con nodos. Eventos (el nodo en el color de su modo) y recordatorios (el círculo los da
 * por hechos; el texto abre su hoja) en orden, y el diamante de Ynara donde cae el ahora. Lo que ya pasó baja de tinta, no de opacidad (AA). Lo de días enteros va al
 * tope, sin hora: «Todo el día» (o los días que toma).
 */
export function Hilo({
  events,
  reminders,
  now,
  here,
  onOpenEvent,
  onToggleReminder,
  onOpenReminder,
  weave,
  label,
}: Props) {
  const t = now.getTime();
  // Se teje una sola vez: una fila que llega o se mueve después no vuelve a entrar.
  const [weaving, setWeaving] = useState(weave);
  useEffect(() => {
    const done = setTimeout(() => setWeaving(false), WEAVE_MS);
    return () => clearTimeout(done);
  }, []);
  const rows: Row[] = [
    ...events.map((e): Row => {
      const whole = isSpanning(e);
      return {
        // Lo de días enteros no tiene hora: va primero y nunca está «en curso».
        at: whole ? Number.NEGATIVE_INFINITY : e.start.getTime(),
        key: `e-${e.key}`,
        className: cn(
          whole && "is-allday",
          e.end.getTime() <= t ? "is-past" : !whole && e.start.getTime() <= t && "is-live",
        ),
        mode: e.mode,
        content: (
          <button
            type="button"
            className="y-agenda-knot-btn"
            data-ev={e.id}
            onClick={() => onOpenEvent(e)}
          >
            {whole ? (
              <span aria-hidden />
            ) : (
              <time dateTime={e.start.toISOString()}>{hhmm(e.start)}</time>
            )}
            <i aria-hidden />
            <span className="y-agenda-what">
              <span className="y-agenda-knot-title">
                {e.title}
                {isGoogleEvent(e.master) ? (
                  <span className="y-agenda-gmark">
                    <span aria-hidden>G</span>
                    <span className="sr-only"> De Google Calendar</span>
                  </span>
                ) : null}
              </span>
              {whole ? <span>{spanLabel(e)}</span> : e.location ? <span>{e.location}</span> : null}
            </span>
          </button>
        ),
      };
    }),
    ...reminders.map((r): Row => {
      return {
        at: r.at.getTime(),
        key: `r-${reminderKey(r)}`,
        className: cn("is-rem", r.done && "is-done", r.ahead && "is-ahead"),
        // Una repetición de otro día se da por hecha cuando toca: la fila solo abre la hoja.
        content: r.ahead ? (
          <button
            type="button"
            className="y-agenda-knot-btn"
            aria-haspopup="dialog"
            onClick={() => onOpenReminder(r)}
          >
            <ReminderTime reminder={r} />
            <i aria-hidden />
            <ReminderWhat reminder={r} />
          </button>
        ) : (
          <div className="y-agenda-knot-pair">
            <button
              type="button"
              className="y-agenda-knot-btn y-agenda-knot-tick"
              aria-pressed={r.done}
              aria-label={`${doneLabel(r, now)}: ${r.text}, ${hhmm(r.at)}`}
              onClick={() => onToggleReminder(r)}
            >
              <ReminderTime reminder={r} />
              <span className="y-check">
                <KitIcon name="check" />
              </span>
            </button>
            <button
              type="button"
              className="y-agenda-knot-open"
              data-reminder={reminderKey(r)}
              aria-haspopup="dialog"
              onClick={() => onOpenReminder(r)}
            >
              <ReminderWhat reminder={r} />
            </button>
          </div>
        ),
      };
    }),
  ].sort((a, b) => a.at - b.at);

  if (here !== undefined) {
    const i = rows.findIndex((r) => r.at > t);
    rows.splice(i === -1 ? rows.length : i, 0, {
      at: t,
      key: "now",
      className: "is-now",
      content: (
        <>
          <span className="y-agenda-now-label">Ahora</span>
          <YnaraDiamond size={32} state="rest" />
          <div className="y-agenda-what">{here}</div>
        </>
      ),
    });
  }

  return (
    <ol className={cn("y-agenda-hilo", weaving && "is-weave")} aria-label={label}>
      {rows.map((r, i) => (
        <li
          key={r.key}
          className={cn("y-agenda-knot", r.className)}
          style={
            {
              "--i": Math.min(i, 6),
              "--c": r.mode ? `var(--m-${r.mode})` : undefined,
            } as CSSProperties
          }
        >
          {r.content}
        </li>
      ))}
    </ol>
  );
}
