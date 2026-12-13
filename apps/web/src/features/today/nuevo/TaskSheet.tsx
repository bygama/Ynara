"use client";

import { usePatchTask } from "@ynara/core/features/today";
import type { Mode, Task, TaskUpdate } from "@ynara/shared-schemas";
import { type FormEvent, useId, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { useToast } from "@/components/kit/ToastStack";
import { MODES } from "@/components/ui/modes";
import { isoLocal, relativeDay } from "@/features/agenda/nuevo/time";
import { scheduleFor, type When, whenOf } from "./tasks";

type Props = {
  task: Task | null;
  now: Date;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja Hoy). */
  onDelete: (task: Task) => void;
};

const WHEN: [When, string][] = [
  ["hoy", "Hoy"],
  ["manana", "Mañana"],
  ["semana", "La semana que viene"],
];
const PICK_MODES = MODES.filter((m) => m.id !== "memoria");

/**
 * La hoja de un pendiente (plan del 12/12; demo `views.js → taskSheet`): corregir el
 * texto, pasarlo a otro día, su modo (el tinte) y si es lo importante. También
 * borrarlo, con deshacer.
 */
export function TaskSheet({ task: open, now, onClose, onDelete }: Props) {
  // Al cerrar, la hoja sale con lo último que mostró.
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const task = open ?? last;
  return (
    <DragSheet open={open !== null} onClose={onClose} title="Pendiente" className="y-hoy-sheet">
      {task ? (
        <TaskForm key={task.id} task={task} now={now} onClose={onClose} onDelete={onDelete} />
      ) : null}
    </DragSheet>
  );
}

function TaskForm({ task, now, onClose, onDelete }: Omit<Props, "task"> & { task: Task }) {
  const id = useId();
  const patch = usePatchTask();
  const toast = useToast();
  const initialWhen = whenOf(task, now);
  const [title, setTitle] = useState(task.title);
  const [when, setWhen] = useState<When | null>(initialWhen);
  const [mode, setMode] = useState<Mode | null>(task.mode ?? null);
  const [important, setImportant] = useState(task.priority === "alta");
  const [error, setError] = useState<string | null>(null);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const v = title.trim();
    if (!v) {
      setError("Escribí qué tenés que hacer.");
      return;
    }
    const changes: TaskUpdate = {};
    if (v !== task.title) changes.title = v;
    if (when && when !== initialWhen) {
      const at = scheduleFor(when, task, now);
      changes.scheduled_at = at ? isoLocal(at) : null;
    }
    if (mode !== (task.mode ?? null)) changes.mode = mode;
    if (important !== (task.priority === "alta")) changes.priority = important ? "alta" : "normal";
    onClose();
    if (!Object.keys(changes).length) return;
    // El aviso sale cuando vuelve el PATCH (con la promesa: la hoja ya se cerró y
    // los callbacks de `mutate` no corren con el formulario desmontado).
    const moved = changes.scheduled_at ? new Date(changes.scheduled_at) : null;
    patch
      .mutateAsync({ id: task.id, patch: changes })
      .then(() =>
        toast(
          moved && when !== "hoy"
            ? `Lo pasé para ${relativeDay(moved, now)}.`
            : "Pendiente actualizado.",
        ),
      )
      .catch(() => toast("No pude guardar el cambio. Volvió como estaba.", { variant: "error" }));
  };

  const errId = `${id}-err`;
  return (
    <form className="y-hoy-form" onSubmit={save} noValidate>
      <div className="y-field">
        <label htmlFor={`${id}-t`}>Qué</label>
        <input
          id={`${id}-t`}
          className="y-input"
          value={title}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            if (error) setError(null);
          }}
        />
        {error ? (
          <p id={errId} className="y-field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <fieldset className="y-hoy-fieldset">
        <legend>Para</legend>
        <div className="y-chips">
          {WHEN.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="y-chip"
              aria-pressed={when === value}
              onClick={() => setWhen(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="y-hoy-fieldset">
        <legend>Modo</legend>
        <div className="y-chips">
          <button
            type="button"
            className="y-chip"
            aria-pressed={mode === null}
            onClick={() => setMode(null)}
          >
            Ninguno
          </button>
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
      <div className="y-hoy-switch-row">
        <span id={`${id}-imp`}>Es lo importante de hoy</span>
        <button
          type="button"
          role="switch"
          className="y-switch"
          aria-checked={important}
          aria-labelledby={`${id}-imp`}
          onClick={() => setImportant((v) => !v)}
        />
      </div>
      <div className="y-hoy-form-foot">
        <button
          type="button"
          className="y-btn y-btn-quiet y-hoy-delete"
          onClick={() => {
            onClose();
            onDelete(task);
          }}
        >
          Borrar
        </button>
        <button type="button" className="y-btn y-btn-ghost" onClick={onClose}>
          Cancelar
        </button>
        <button type="submit" className="y-btn y-btn-primary">
          Guardar
        </button>
      </div>
    </form>
  );
}
