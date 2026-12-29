"use client";

import type { Mode } from "@ynara/shared-schemas";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { MODES } from "@/components/ui/modes";
import { formatDuration, formatWhen, toLocalInput } from "./time";

export type EventValues = {
  title: string;
  start: Date;
  /** Duración en minutos. */
  mins: number;
  mode: Mode | null;
  location: string | null;
};

type Props = {
  initial: EventValues;
  now: Date;
  /** Ya existe: no se avisa que pasó si no se le cambió la fecha. */
  existing?: boolean;
  /** Por qué no se puede cambiar cuándo es (una serie, algo de días enteros). */
  fixedWhen?: string;
  /** El campo que recibe el foco al aparecer. Sin él, no se mueve. */
  focus?: "title" | "when";
  submit: string;
  /** Hay un guardado en curso de antes (la hoja se cerró y se volvió a abrir): no se suma otro. */
  busy?: boolean;
  /** Lo que se dice si no se pudo guardar. */
  failed: string;
  onSubmit: (values: EventValues) => Promise<void>;
  onCancel: () => void;
};

const DURATIONS = [15, 30, 45, 60, 90, 120, 180];
const PICK_MODES = MODES.filter((m) => m.id !== "memoria");

/** Los campos de un evento, con la vista previa de lo que va a quedar: crear, editar y duplicar. */
export function EventForm({
  initial,
  now,
  existing = false,
  fixedWhen,
  focus,
  submit: submitLabel,
  busy = false,
  failed,
  onSubmit,
  onCancel,
}: Props) {
  const id = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const whenRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(initial.title);
  const [when, setWhen] = useState(toLocalInput(initial.start));
  const [mins, setMins] = useState(initial.mins);
  const [mode, setMode] = useState<Mode | null>(initial.mode);
  const [location, setLocation] = useState(initial.location ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field: "title" | "when" | null; text: string } | null>(null);

  useEffect(() => {
    (focus === "when" ? whenRef : focus === "title" ? titleRef : null)?.current?.focus();
  }, [focus]);

  // Sin tocar la fecha queda la de siempre, con sus segundos.
  const moved = when !== toLocalInput(initial.start);
  const start = moved ? new Date(when) : initial.start;
  const valid = !Number.isNaN(start.getTime());
  // Se puede agendar algo pasado (para dejarlo anotado), pero se avisa.
  const past = valid && start < now && !fixedWhen && (!existing || moved);
  const durations = DURATIONS.includes(initial.mins)
    ? DURATIONS
    : [...DURATIONS, initial.mins].sort((a, b) => a - b);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || busy) return;
    if (!title.trim()) {
      setError({ field: "title", text: "Ponele un título." });
      return;
    }
    if (!valid) {
      setError({ field: "when", text: "Falta el día y la hora." });
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSubmit({
        title: title.trim(),
        start,
        mins,
        mode,
        location: location.trim() || null,
      });
    } catch {
      setError({ field: null, text: failed });
      setSaving(false);
    }
  };

  const errId = `${id}-err`;
  return (
    <form className="y-agenda-form" onSubmit={submit} noValidate>
      <p className="y-agenda-preview" aria-live="polite">
        {fixedWhen ??
          (valid
            ? `${title.trim() || "Sin título"} · ${formatWhen(start, now)} · ${formatDuration(mins)}`
            : "Elegí el día y la hora.")}
        {past ? (
          <span className="y-agenda-past">
            {existing ? "Eso ya pasó, ¿lo dejo igual?" : "Eso ya pasó, ¿lo agendo igual?"}
          </span>
        ) : null}
      </p>
      <div className="y-field">
        <label htmlFor={`${id}-t`}>Qué</label>
        <input
          ref={titleRef}
          id={`${id}-t`}
          className="y-input"
          value={title}
          autoComplete="off"
          aria-invalid={error?.field === "title" || undefined}
          aria-describedby={error?.field === "title" ? errId : undefined}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      {fixedWhen ? null : (
        <div className="y-agenda-form-pair">
          <div className="y-field">
            <label htmlFor={`${id}-w`}>Cuándo</label>
            <input
              ref={whenRef}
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
              value={mins}
              onChange={(e) => setMins(Number(e.target.value))}
            >
              {durations.map((m) => (
                <option key={m} value={m}>
                  {formatDuration(m)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="y-field">
        <label htmlFor={`${id}-l`}>Dónde (opcional)</label>
        <input
          id={`${id}-l`}
          className="y-input"
          value={location}
          autoComplete="off"
          onChange={(e) => setLocation(e.target.value)}
        />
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
      {busy && !saving ? (
        <p className="y-small">Todavía estoy guardando el cambio anterior.</p>
      ) : null}
      <div className="y-agenda-form-foot">
        <button
          type="button"
          className="y-btn y-btn-ghost"
          // Con el guardado en camino no hay qué cancelar, y si falla se dice acá.
          disabled={saving}
          onClick={onCancel}
        >
          Cancelar
        </button>
        <button type="submit" className="y-btn y-btn-primary" disabled={saving || busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
