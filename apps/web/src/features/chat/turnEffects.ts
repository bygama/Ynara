import type { TurnStep } from "@ynara/core/features/chat";
import type { Action } from "@ynara/shared-schemas";

/**
 * Lo que dejó escrito un turno, según lo que guarda la respuesta: sus acciones
 * (`actions`, con el resultado de cada tool) o, si no las trae, sus pasos
 * (`steps`, solo el nombre y cómo terminó).
 */

/** Las tools que solo miran: no cambian nada de la persona. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "calendar.list_events",
  "task.list_tasks",
  "reminder.list",
  "memory.search",
]);

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name);
}

/**
 * Si la acción cambió algo: una tool que escribe, que no falló, que no fue un
 * stub sin efecto ni quedó esperando confirmación, y que no respondió que ya
 * estaba así (`created: false`, `changed: false`). Una tool desconocida cuenta
 * como escritura: ante la duda, se la trata como si hubiera hecho algo.
 */
export function actionWrote(action: Action): boolean {
  if (isReadOnlyTool(action.name)) return false;
  const result = action.result;
  if ("error" in result && result.error != null) return false;
  if (result.status === "not_wired" || result.status === "confirmation_required") return false;
  return result.created !== false && result.changed !== false;
}

/**
 * Las tools con las que la respuesta escribió algo: lo dicen sus acciones y, sin
 * ellas, sus pasos terminados bien de una tool que escribe.
 */
export function writtenTools(message: { actions?: Action[]; steps?: TurnStep[] }): string[] {
  if (message.actions && message.actions.length > 0)
    return message.actions.filter(actionWrote).map((a) => a.name);
  return (message.steps ?? [])
    .filter((s) => s.status === "done" && !isReadOnlyTool(s.tool))
    .map((s) => s.tool);
}

/**
 * Los pasos que cuenta el registro de la respuesta: sin los de una tool que
 * escribe pero no cambió nada (un alta frenada porque ya había algo parecido, un
 * borrado que esperó confirmación). Lo dice el paso (`no_effect`) o, si lo guardó
 * una versión anterior, su acción: detenida a mitad, la respuesta no las trae.
 */
export function countedSteps(message: {
  actions?: Action[];
  steps?: TurnStep[];
}): TurnStep[] | undefined {
  const left = [...(message.actions ?? [])];
  return message.steps?.filter((step) => {
    const at = left.findIndex((action) => action.name === step.tool);
    const [action] = at === -1 ? [] : left.splice(at, 1);
    if (step.status === "no_effect") return false;
    if (action === undefined || step.status !== "done" || isReadOnlyTool(step.tool)) return true;
    return actionWrote(action);
  });
}

/** Si la respuesta escribió algo. */
export function turnWrote(message: { actions?: Action[]; steps?: TurnStep[] }): boolean {
  return writtenTools(message).length > 0;
}

function idOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Los ids de lo que cambió una acción: el que pidió (`event_id`, `task_id`,
 * `reminder_id`), el que devolvió (`id`) y el de lo que borró (`deleted.id`).
 * Una acción que no cambió nada (ver `actionWrote`) no toca ningún id.
 */
export function touchedIds(action: Action): string[] {
  if (!actionWrote(action)) return [];
  const { arguments: args, result } = action;
  const deleted =
    typeof result.deleted === "object" && result.deleted !== null
      ? (result.deleted as Record<string, unknown>).id
      : undefined;
  return [args.event_id, args.task_id, args.reminder_id, result.id, deleted]
    .map(idOf)
    .filter((id): id is string => id !== null);
}

/**
 * Por respuesta, los ids que tocaron las respuestas que vinieron después: su
 * «Deshacer» ya no deshace solo lo suyo (lo creado se movió o se borró).
 */
export function touchedLaterById(
  messages: readonly { id: string; actions?: Action[] }[],
): Map<string, ReadonlySet<string>> {
  const byId = new Map<string, ReadonlySet<string>>();
  const later = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message?.actions || message.actions.length === 0) continue;
    byId.set(message.id, new Set(later));
    for (const action of message.actions) for (const id of touchedIds(action)) later.add(id);
  }
  return byId;
}
