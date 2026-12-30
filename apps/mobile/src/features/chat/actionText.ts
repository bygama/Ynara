import type { Action } from "@ynara/shared-schemas";

/**
 * Las tools que editan, borran o completan: la etiqueta si cambió algo, la de
 * «no cambió nada» (`changed === false`) y de dónde sale el detalle.
 */
const EDITS: Readonly<
  Record<string, { label: string; unchanged?: string; field: string; deleted?: boolean }>
> = {
  "calendar.update_event": { label: "Evento cambiado", unchanged: "Ya estaba así", field: "title" },
  "calendar.delete_event": { label: "Evento borrado", field: "title", deleted: true },
  "task.complete_task": { label: "Tarea", field: "title" },
  "reminder.update": {
    label: "Recordatorio cambiado",
    unchanged: "Ya estaba así",
    field: "text",
  },
  "reminder.cancel": { label: "Recordatorio cancelado", field: "text", deleted: true },
};

/** «Hecha» / «Reabierta», o «Ya estaba…» si la tarea no cambió. */
function taskLabel(result: Action["result"]): string {
  const done = result.status === "done";
  if (result.changed === false) return done ? "Ya estaba hecha" : "Ya estaba pendiente";
  return done ? "Hecha" : "Reabierta";
}

/** Un alta que encontró la misma fila (`created: false`): no se creó nada. */
const ALREADY: Readonly<Record<string, string>> = {
  "calendar.create_event": "Ya estaba en tu agenda",
  "reminder.set": "Ya estaba guardado el recordatorio",
  "task.create_task": "Ya estaba en tus pendientes",
};

/** Lo que dice la card de una acción, o `null` si no hubo nada hecho que contar. */
export function describeAction(
  action: Action,
): { label: string; detail?: string; memory: boolean } | null {
  const args = action.arguments;
  const result = action.result;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  // Un borrado o un cambio de memoria que espera confirmación no hizo nada: no hay card.
  if (result.status === "confirmation_required") return null;
  const edit = Object.hasOwn(EDITS, action.name) ? EDITS[action.name] : undefined;
  if (edit) {
    if ("error" in result) return { label: "No se pudo completar", memory: false };
    const row = edit.deleted ? result.deleted : result;
    const detail =
      typeof row === "object" && row !== null
        ? str((row as Record<string, unknown>)[edit.field])
        : undefined;
    const label =
      action.name === "task.complete_task"
        ? taskLabel(result)
        : result.changed === false && edit.unchanged
          ? edit.unchanged
          : edit.label;
    return { label, detail, memory: false };
  }
  if (result.created === false && Object.hasOwn(ALREADY, action.name)) {
    // Se cita la fila que está, no la que se pidió.
    const detail = str(result.title) ?? str(result.text) ?? str(args.title) ?? str(args.text);
    return { label: ALREADY[action.name] ?? "Ya estaba", detail, memory: false };
  }
  if (action.name.startsWith("calendar")) {
    return { label: "Evento agendado", detail: str(args.title), memory: false };
  }
  if (action.name.startsWith("reminder")) {
    return { label: "Recordatorio", detail: str(args.text), memory: false };
  }
  if (action.name.startsWith("memory")) {
    return { label: "Memoria guardada", detail: str(args.content), memory: true };
  }
  return { label: action.name, memory: false };
}
