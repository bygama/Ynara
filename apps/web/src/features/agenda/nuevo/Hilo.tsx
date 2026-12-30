"use client";

import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import type { MenuEntry } from "@/components/kit/Menu";
import { appear } from "@/components/kit/micro";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { type DayEvent, type DayReminder, reminderKey } from "./day";
import { EventItem, type OpenEvent } from "./EventItem";
import { describeEvent } from "./eventView";
import { capitalize, dayDiff, hhmm } from "./time";

type Props = {
  events: readonly DayEvent[];
  reminders: readonly DayReminder[];
  now: Date;
  /** Lo que dice el «Ahora» (el diamante donde cae este momento). Sin esto, no hay «Ahora». */
  here?: ReactNode;
  onOpenEvent: OpenEvent;
  /** Las acciones de un evento con clic derecho o apretando largo. */
  actionsFor?: (event: DayEvent) => MenuEntry[];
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

type Row = {
  at: number;
  key: string;
  className: string;
  style?: CSSProperties;
  content: ReactNode;
};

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
  actionsFor,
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
      const view = describeEvent(e, now);
      return {
        // Lo de días enteros no tiene hora: va primero y nunca está «en curso».
        at: view.whole ? Number.NEGATIVE_INFINITY : e.start.getTime(),
        key: `e-${e.key}`,
        className: cn(view.whole && "is-allday", view.past && "is-past", view.live && "is-live"),
        style: view.style,
        content: (
          <EventItem
            event={e}
            now={now}
            size="row"
            onOpen={onOpenEvent}
            actions={actionsFor?.(e)}
          />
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

  // Lo que se suma con la pantalla abierta entra con movimiento; lo del comienzo, no.
  const listRef = useRef<HTMLOListElement>(null);
  const reduced = useReducedMotion();
  const seen = useRef<ReadonlySet<string> | null>(null);
  const keys = rows.map((r) => r.key).join("\n");
  useLayoutEffect(() => {
    const before = seen.current;
    const now = keys.split("\n");
    seen.current = new Set(now);
    // De nada a algo es la primera carga: ahí ya se teje el hilo.
    if (!before || before.size < 2) return;
    now.forEach((key, i) => {
      if (!before.has(key)) appear(listRef.current?.children[i] ?? null, { reduced });
    });
  }, [keys, reduced]);

  return (
    <ol ref={listRef} className={cn("y-agenda-hilo", weaving && "is-weave")} aria-label={label}>
      {rows.map((r, i) => (
        <li
          key={r.key}
          className={cn("y-agenda-knot", r.className)}
          style={
            {
              "--i": Math.min(i, 6),
              ...r.style,
            } as CSSProperties
          }
        >
          {r.content}
        </li>
      ))}
    </ol>
  );
}
