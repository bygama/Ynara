"use client";

import { type AgendaEvent, useCreateEvent } from "@ynara/core/features/agenda";
import type { Mode } from "@ynara/shared-schemas";
import { useEffect, useRef, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { useToast } from "@/components/kit/ToastStack";
import { EventForm, type EventValues, toEventCreate } from "./EventForm";

/** Lo que entendió el alta en lenguaje natural (o el punto de partida para cargarlo a mano). */
export type EventDraft = { title: string; start: Date; mins?: number };

type Props = {
  draft: EventDraft | null;
  now: Date;
  /** Modo con el que arranca (el activo). */
  defaultMode: Mode;
  onClose: () => void;
  /** `here`: la hoja que lo creó sigue abierta (se cierra y se va a su día). */
  onCreated: (event: AgendaEvent, here: boolean) => void;
  /** Lo escrito iba para un recordatorio. */
  onReminder: (title: string, at: Date) => void;
  /** Los que se están borrando. */
  hidden?: ReadonlySet<string>;
};

const CREATE_FAILED = "No pude agendarlo. Probá de nuevo en un rato.";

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
  hidden,
}: Props) {
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [last, setLast] = useState(open);
  // Cada apertura es un formulario nuevo, aunque arranque igual que el anterior.
  const [opened, setOpened] = useState(0);
  if (open && open !== last) {
    setLast(open);
    setOpened(opened + 1);
  }
  const draft = open ?? last;
  const create = useCreateEvent();
  const toast = useToast();
  // Un guardado lento no cierra la hoja de otro: solo la que lo mandó.
  const shown = useRef<EventDraft | null>(null);
  useEffect(() => {
    shown.current = open;
  }, [open]);
  const save = async (v: EventValues) => {
    const mine = shown.current;
    const same = () => mine !== null && shown.current === mine;
    try {
      const event = await create.mutateAsync(toEventCreate(v));
      onCreated(event, same());
    } catch (error) {
      // Con la hoja a la vista lo dice el formulario, que conserva lo escrito.
      if (same()) throw error;
      toast(CREATE_FAILED, { variant: "error" });
    }
  };
  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title="Revisá antes de agendar"
      className="y-agenda-sheet"
    >
      {draft ? (
        <EventForm
          key={opened}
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
          failed={CREATE_FAILED}
          hidden={hidden}
          onCancel={onClose}
          onReminder={onReminder}
          onSubmit={save}
        />
      ) : null}
    </DragSheet>
  );
}
