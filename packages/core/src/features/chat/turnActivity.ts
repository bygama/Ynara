/**
 * Lo que hace Ynara en un turno en curso, según los eventos del stream (#598).
 * Es efímero: vive en el mensaje mientras el stream está abierto y no se
 * persiste.
 *
 * - `thinking`: desde el envío hasta que llega algo.
 * - `reasoning`: llega razonamiento del modelo.
 * - `writing`: llega texto de la respuesta.
 * - `step`: corre una tool (solo su nombre, nunca sus argumentos: regla
 *   #4a). `at` es cuándo arrancó (`Date.now()`) y `done`, que ya terminó bien;
 *   una que falló vuelve a `thinking`. Dura hasta que llega razonamiento o
 *   texto.
 */
export type TurnActivity =
  | { kind: "thinking" }
  | { kind: "reasoning" }
  | { kind: "writing" }
  | { kind: "step"; tool: string; at: number; done?: boolean };

/**
 * Cuánto sostiene la cabecera el verbo de una tool que ya terminó, contado
 * desde que arrancó: una tool tarda milisegundos y sin esto su verbo no se
 * vería nunca (un cambio de la cabecera espera 300 ms). Pasado ese tiempo, si
 * el modelo todavía no siguió, vuelve a «Pensando»: es lo que está haciendo.
 */
export const STEP_HOLD_MS = 700;

/**
 * Separador entre dos tramos de un turno: el backend lo pone entre el texto de
 * una vuelta del tool loop y el de la siguiente (`SEGMENT_SEPARATOR`), y el
 * front lo pone entre el razonamiento de una vuelta y el de la siguiente.
 */
export const TURN_SEGMENT_SEPARATOR = "\n\n";

/** El verbo de la cabecera cuando Ynara piensa, o corre una tool que no conoce. */
export const THINKING_VERB = "Pensando";

/**
 * Qué dice la cabecera mientras corre cada tool de `apps/backend/docs/TOOLS.md`.
 * Cortos y en presente, como «Pensando»: lo que hace Ynara, no la tool.
 * `mode.switch` todavía no existe en el backend; queda para cuando llegue.
 */
const STEP_VERBS: Readonly<Record<string, string>> = {
  "calendar.create_event": "Agendando",
  "calendar.list_events": "Mirando tu agenda",
  "task.create_task": "Anotando",
  "task.list_tasks": "Mirando tus pendientes",
  "reminder.set": "Programando el recordatorio",
  "reminder.list": "Mirando tus recordatorios",
  "calendar.update_event": "Cambiando el evento",
  "calendar.delete_event": "Borrando",
  "task.complete_task": "Tachando",
  "reminder.update": "Cambiando el recordatorio",
  "reminder.cancel": "Cancelando",
  "memory.add": "Guardando",
  "memory.update": "Guardando",
  "memory.search": "Recordando",
  "memory.delete": "Olvidando",
  "mode.switch": "Cambiando de modo",
};

/** El verbo de una tool, o `null` si no está en el catálogo (la cabecera dice «Pensando»). */
export function stepVerb(tool: string): string | null {
  return Object.hasOwn(STEP_VERBS, tool) ? (STEP_VERBS[tool] ?? null) : null;
}

/**
 * El texto que guardó el backend de un turno que el proveedor rechazó
 * (`finish_reason="content_filter"`, ADR-031 D7), a partir del que se mostró.
 *
 * En vivo, el parcial de la llamada rechazada ya salió y no se guarda; después
 * sale el acuse o el texto de respaldo como un tramo entero, en un solo
 * `token`. Lo mostrado es entonces
 * `previo [sep] parcial [sep] final` y lo guardado `previo [sep] final`, donde
 * `previo` es el texto de las vueltas anteriores: todo lo que había al llegar
 * el último `step` (`callStart`, la llamada rechazada es la que viene después
 * de la última tool) y `final` es el último `token` (`lastDelta`).
 *
 * Si lo mostrado no tiene esa forma (el stream cosmético, que re-trocea el
 * texto ya guardado), se devuelve tal cual. Un límite conocido: si el modelo
 * llamó solo tools que no existen (que no emiten `step`), el texto de esa
 * vuelta se cuenta como parte del parcial.
 */
export function savedTextAfterRefusal(shown: string, callStart: number, lastDelta: string): string {
  if (lastDelta === "" || shown === lastDelta) return shown;
  if (!shown.endsWith(TURN_SEGMENT_SEPARATOR + lastDelta)) return shown;
  const previous = shown.slice(0, callStart);
  return previous === "" ? lastDelta : previous + TURN_SEGMENT_SEPARATOR + lastDelta;
}
