"use client";

import { isTaskGone, usePatchTask } from "@ynara/core/features/today";
import type { Mode, Task, TaskUpdate } from "@ynara/shared-schemas";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { ChipGroup } from "@/components/kit/Chip";
import { DragSheet } from "@/components/kit/DragSheet";
import { Field, focusFirstError, Input } from "@/components/kit/Field";
import { useToast } from "@/components/kit/ToastStack";
import { Switch } from "@/components/kit/Toggle";
import { MODES } from "@/components/ui/modes";
import { dayDiff, isoLocal, relativeDay } from "@/features/agenda/nuevo/time";
import { UNCLEAR, WhenField } from "@/features/agenda/nuevo/WhenField";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { scheduledAt, whenOf } from "./tasks";

type Props = {
  task: Task | null;
  now: Date;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja Hoy). */
  onDelete: (task: Task) => void;
};

const PICK_MODES: readonly { value: Mode | "ninguno"; label: string }[] = [
  { value: "ninguno", label: "Ninguno" },
  ...MODES.filter((m) => m.id !== "memoria").map((m) => ({ value: m.id, label: m.label })),
];

/**
 * La hoja de un pendiente (plan del 12/12; demo `views.js → taskSheet`): corregir el
 * texto, el día y la hora, su modo (el tinte) y si es lo importante. También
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
  const reduced = useReducedMotion();
  const formRef = useRef<HTMLFormElement>(null);
  const patch = usePatchTask();
  const toast = useToast();
  const [initialWhen] = useState(() => whenOf(task, now));
  const [title, setTitle] = useState(task.title);
  const [when, setWhen] = useState(initialWhen);
  const [mode, setMode] = useState<Mode | null>(task.mode ?? null);
  const [important, setImportant] = useState(task.priority === "alta");
  const [error, setError] = useState<string | null>(null);
  const [whenError, setWhenError] = useState<string | null>(null);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const v = title.trim();
    if (!v || when.unclear) {
      if (!v) setError("Escribí qué tenés que hacer.");
      if (when.unclear) setWhenError(UNCLEAR);
      focusFirstError(formRef.current, { reduced });
      return;
    }
    const changes: TaskUpdate = {};
    if (v !== task.title) changes.title = v;
    if (when.time !== initialWhen.time || dayDiff(when.day, initialWhen.day) !== 0) {
      const at = scheduledAt(when, now);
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
          moved && dayDiff(moved, now) !== 0
            ? `Lo pasé para ${relativeDay(moved, now)}.`
            : "Pendiente actualizado.",
        ),
      )
      .catch((error: unknown) => {
        if (isTaskGone(error)) return;
        toast("No pude guardar el cambio. Volvió como estaba.", { variant: "error" });
      });
  };

  return (
    <form ref={formRef} className="y-hoy-form" onSubmit={save} noValidate>
      <Input
        label="Qué"
        value={title}
        maxLength={200}
        autoComplete="off"
        error={error}
        onChange={(e) => {
          setTitle(e.target.value);
          if (error) setError(null);
        }}
      />
      <WhenField value={when} now={now} error={whenError} onChange={setWhen} />
      <Field group label="Modo">
        {(control) => (
          <ChipGroup
            aria-labelledby={control["aria-labelledby"]}
            options={PICK_MODES}
            value={mode ?? "ninguno"}
            onChange={(next) => setMode(next === "ninguno" ? null : next)}
          />
        )}
      </Field>
      <div className="y-hoy-switch-row">
        <span id={`${id}-imp`}>Es lo importante de hoy</span>
        <Switch checked={important} onChange={setImportant} aria-labelledby={`${id}-imp`} />
      </div>
      <div className="y-hoy-form-foot">
        <Button
          variant="quiet"
          className="y-hoy-delete"
          onClick={() => {
            onClose();
            onDelete(task);
          }}
        >
          Borrar
        </Button>
        <Button onClick={onClose}>Cancelar</Button>
        <Button type="submit" variant="primary">
          Guardar
        </Button>
      </div>
    </form>
  );
}
