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
 * Si la respuesta escribió algo: lo dicen sus acciones y, sin ellas, sus pasos
 * terminados bien de una tool que escribe.
 */
export function turnWrote(message: { actions?: Action[]; steps?: TurnStep[] }): boolean {
  if (message.actions && message.actions.length > 0) return message.actions.some(actionWrote);
  return (message.steps ?? []).some((s) => s.status === "done" && !isReadOnlyTool(s.tool));
}
