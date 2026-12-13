"use client";

import { type AgendaEvent, useCreateEvent } from "@ynara/core/features/agenda";
import type { Mode } from "@ynara/shared-schemas";
import { type FormEvent, useId, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { MODES } from "@/components/ui/modes";
import { formatDuration, formatWhen, isoLocal, toLocalInput } from "./time";

/** Lo que entendió el alta en lenguaje natural (o el punto de partida para cargarlo a mano). */
export type EventDraft = { title: string; start: Date };

type Props = {
  draft: EventDraft | null;
  now: Date;
  /** Modo con el que arranca (el activo). */
  defaultMode: Mode;
  onClose: () => void;
  onCreated: (event: AgendaEvent) => void;
};

const DURATIONS = [15, 30, 45, 60, 90, 120, 180];
const PICK_MODES = MODES.filter((m) => m.id !== "memoria");

/**
 * La vista previa antes de crear (plan del 12/12): lo que entendió la Agenda, para
 * corregir antes de agendar. También es «cargalo a mano» cuando no entendió cuándo.
 */
export function NewEventSheet({ draft: open, now, defaultMode, onClose, onCreated }: Props) {
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const draft = open ?? last;
  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title="Revisá antes de agendar"
      className="y-agenda-sheet"
    >
      {draft ? (
        <DraftForm
          key={`${draft.title}@${draft.start.getTime()}`}
          draft={draft}
          now={now}
          defaultMode={defaultMode}
          onClose={onClose}
          onCreated={onCreated}
        />
      ) : null}
    </DragSheet>
  );
}

function DraftForm({
  draft,
  now,
  defaultMode,
  onClose,
  onCreated,
}: Omit<Props, "draft"> & { draft: EventDraft }) {
  const id = useId();
  const create = useCreateEvent();
  const [title, setTitle] = useState(draft.title);
  const [when, setWhen] = useState(toLocalInput(draft.start));
  const [dur, setDur] = useState(60);
  const [mode, setMode] = useState<Mode>(defaultMode === "memoria" ? "productividad" : defaultMode);
  const [error, setError] = useState<{ field: "title" | "when" | null; text: string } | null>(null);

  const start = new Date(when);
  const valid = !Number.isNaN(start.getTime());
  // Se puede agendar algo pasado (para dejarlo anotado), pero se avisa.
  const past = valid && start < now;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError({ field: "title", text: "Ponele un título." });
      return;
    }
    if (!valid) {
      setError({ field: "when", text: "Falta el día y la hora." });
      return;
    }
    setError(null);
    try {
      const created = await create.mutateAsync({
        title: title.trim(),
        start_at: isoLocal(start),
        duration_min: dur,
        mode,
      });
      onCreated(created);
    } catch {
      setError({ field: null, text: "No pude agendarlo. Probá de nuevo en un rato." });
    }
  };

  const errId = `${id}-err`;
  return (
    <form className="y-agenda-form" onSubmit={submit} noValidate>
      <p className="y-agenda-preview" aria-live="polite">
        {valid
          ? `${title.trim() || "Sin título"} · ${formatWhen(start, now)} · ${formatDuration(dur)}`
          : "Elegí el día y la hora."}
        {past ? <span className="y-agenda-past">Eso ya pasó, ¿lo agendo igual?</span> : null}
      </p>
      <div className="y-field">
        <label htmlFor={`${id}-t`}>Qué</label>
        <input
          id={`${id}-t`}
          className="y-input"
          value={title}
          autoComplete="off"
          aria-invalid={error?.field === "title" || undefined}
          aria-describedby={error?.field === "title" ? errId : undefined}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div className="y-agenda-form-pair">
        <div className="y-field">
          <label htmlFor={`${id}-w`}>Cuándo</label>
          <input
            id={`${id}-w`}
            className="y-input"
            type="datetime-local"
            value={when}
            aria-invalid={error?.field === "when" || undefined}
            aria-describedby={error?.field === "when" ? errId : undefined}
            onChange={(e) => setWhen(e.target.value)}
          />
        </div>
        <div className="y-field">
          <label htmlFor={`${id}-d`}>Duración</label>
          <select
            id={`${id}-d`}
            className="y-input"
            value={dur}
            onChange={(e) => setDur(Number(e.target.value))}
          >
            {DURATIONS.map((m) => (
              <option key={m} value={m}>
                {formatDuration(m)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="y-field y-agenda-modes">
        <legend>Modo</legend>
        <div className="y-chips">
          {PICK_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className="y-chip"
              aria-pressed={mode === m.id}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </fieldset>
      {error ? (
        <p id={errId} className="y-field-error" role="alert">
          {error.text}
        </p>
      ) : null}
      <div className="y-agenda-form-foot">
        <button type="button" className="y-btn y-btn-ghost" onClick={onClose}>
          Cancelar
        </button>
        <button type="submit" className="y-btn y-btn-primary" disabled={create.isPending}>
          Agendar
        </button>
      </div>
    </form>
  );
}
