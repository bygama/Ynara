"use client";

import { type CSSProperties, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { MODE_BY_ID } from "@/components/ui/modes";
import { type DayEvent, isGoogleEvent } from "./day";
import { capitalize, formatDuration, hhmm, relativeDay } from "./time";

type Props = {
  event: DayEvent | null;
  now: Date;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja quien abre la hoja). */
  onDelete: (event: DayEvent) => void;
};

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
        [
          "Cuándo",
          `${capitalize(relativeDay(event.start, now))}, de ${hhmm(event.start)} a ${hhmm(event.end)} (${formatDuration(
            Math.round((event.end.getTime() - event.start.getTime()) / 60_000),
          )})`,
        ],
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
