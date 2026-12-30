"use client";

import { type AgendaEvent, useCreateEvent } from "@ynara/core/features/agenda";
import type { Mode } from "@ynara/shared-schemas";
import { useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { EventForm, toEventCreate } from "./EventForm";

/** Lo que entendió el alta en lenguaje natural (o el punto de partida para cargarlo a mano). */
export type EventDraft = { title: string; start: Date; mins?: number };

type Props = {
  draft: EventDraft | null;
  now: Date;
  /** Modo con el que arranca (el activo). */
  defaultMode: Mode;
  onClose: () => void;
  onCreated: (event: AgendaEvent) => void;
  /** Lo escrito iba para un recordatorio. */
  onReminder: (title: string, at: Date) => void;
};

/**
 * La vista previa antes de crear (plan del 12/12): lo que entendió la Agenda, para
 * corregir antes de agendar. También es «cargalo a mano» cuando no entendió cuándo.
 */
export function NewEventSheet({
  draft: open,
  now,
  defaultMode,
  onClose,
  onCreated,
  onReminder,
}: Props) {
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const draft = open ?? last;
  const create = useCreateEvent();
  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title="Revisá antes de agendar"
      className="y-agenda-sheet"
    >
      {draft ? (
        <EventForm
          key={`${draft.title}@${draft.start.getTime()}`}
          initial={{
            title: draft.title,
            start: draft.start,
            mins: draft.mins ?? 60,
            allDay: false,
            mode: defaultMode === "memoria" ? "productividad" : defaultMode,
            location: null,
            recurrence: null,
            notes: null,
            url: null,
          }}
          now={now}
          submit="Agendar"
          busy={create.isPending}
          failed="No pude agendarlo. Probá de nuevo en un rato."
          onCancel={onClose}
          onReminder={onReminder}
          onSubmit={async (v) => {
            onCreated(await create.mutateAsync(toEventCreate(v)));
          }}
        />
      ) : null}
    </DragSheet>
  );
}
