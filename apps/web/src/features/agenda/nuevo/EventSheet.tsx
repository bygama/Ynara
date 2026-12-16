"use client";

import { type CSSProperties, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { MODE_BY_ID } from "@/components/ui/modes";
import { type DayEvent, isGoogleEvent, isSpanning, lastDay, plural } from "./day";
import { capitalize, dayDiff, formatDuration, hhmm, relativeDay } from "./time";

type Props = {
  event: DayEvent | null;
  now: Date;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja quien abre la hoja). */
  onDelete: (event: DayEvent) => void;
};

/** «De hoy», «Del viernes» (de + el = del). */
const fromDay = (rel: string) => (rel.startsWith("el ") ? `Del ${rel.slice(3)}` : `De ${rel}`);
/** «a mañana», «al domingo» (a + el = al). */
const toDay = (rel: string) => (rel.startsWith("el ") ? `al ${rel.slice(3)}` : `a ${rel}`);

/**
 * Cuándo es: «Hoy, de 10:00 a 11:30 (1 h 30 min)»; de día completo, «Hoy, todo el día» o
 * «Del viernes al domingo, todo el día (3 días)»; con hora y de más de un día, de qué
 * día y hora a cuál.
 */
function whenText(event: DayEvent, now: Date): string {
  const first = relativeDay(event.start, now);
  if (!isSpanning(event)) {
    const mins = Math.round((event.end.getTime() - event.start.getTime()) / 60_000);
    return `${capitalize(first)}, de ${hhmm(event.start)} a ${hhmm(event.end)} (${formatDuration(mins)})`;
  }
  const last = lastDay(event);
  const days = dayDiff(last, event.start) + 1;
  if (event.allDay) {
    if (days === 1) return `${capitalize(first)}, todo el día`;
    return `${fromDay(first)} ${toDay(relativeDay(last, now))}, todo el día (${plural(days, "día", "días")})`;
  }
  return `${fromDay(first)} ${hhmm(event.start)} ${toDay(relativeDay(event.end, now))} ${hhmm(event.end)}`;
}

/**
 * La hoja de un evento, en lectura (plan del 12/12): cuándo, dónde, el modo y si se
 * repite. Cambiarlo se le pide a Ynara; desde acá se puede borrar, con deshacer (salvo los
 * importados de Google, que son de solo lectura).
 */
export function EventSheet({ event: open, now, onClose, onDelete }: Props) {
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const event = open ?? last;
  // Un evento importado de Google es de solo lectura (ADR-041 D4): sin borrar.
  const readOnly = event ? isGoogleEvent(event.master) : false;
  const rows: [string, string][] = event
    ? [
        ["Cuándo", whenText(event, now)],
        ...(event.location ? ([["Dónde", event.location]] as [string, string][]) : []),
        ["Modo", event.mode ? MODE_BY_ID[event.mode].label : "Sin modo"],
        ...(event.recurring
          ? ([["Se repite", "Sí, es parte de una serie"]] as [string, string][])
          : []),
        ...(readOnly
          ? ([["Origen", "Google Calendar. Acá es de solo lectura: se cambia en Google."]] as [
              string,
              string,
            ][])
          : []),
      ]
    : [];
  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title={event?.title ?? ""}
      className="y-agenda-sheet"
      footer={
        event ? (
          <>
            {readOnly ? null : (
              <button
                type="button"
                className="y-btn y-btn-quiet y-agenda-delete"
                onClick={() => onDelete(event)}
              >
                {event.recurring ? "Borrar la serie" : "Borrar"}
              </button>
            )}
            <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
              Listo
            </button>
          </>
        ) : null
      }
    >
      {event ? (
        <dl
          className="y-agenda-ev-rows"
          style={{ "--c": event.mode ? `var(--m-${event.mode})` : undefined } as CSSProperties}
        >
          {rows.map(([label, value]) => (
            <div key={label} className="y-agenda-ev-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </DragSheet>
  );
}
