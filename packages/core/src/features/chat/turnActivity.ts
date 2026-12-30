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
  "task.delete_task": "Borrando",
  "reminder.update": "Cambiando el recordatorio",
  "reminder.cancel": "Cancelando",
  "memory.add": "Guardando",
  "memory.update": "Guardando",
  "memory.search": "Recordando",
  "memory.delete": "Olvidando",
  "mode.switch": "Cambiando de modo",
};

/**
 * Un paso del turno: una tool que corrió (solo su nombre, regla #4a) y cómo
 * terminó. Se guarda en la respuesta para su registro («Agendó 1»).
 */
export type TurnStep = { tool: string; status: "running" | "done" | "no_effect" | "error" };

/**
 * Cómo se cuenta cada tool en el registro del turno, en pasado:
 * - `row`: la fila que la despliega («Agendó un evento»);
 * - `failed`: la fila si falló («No pudo agendar»);
 * - `sum`: cómo suma en la línea («Agendó 2»). Dos tools con la misma `sum`
 *   se suman juntas; las que solo miran («Miró tu agenda») no suman (`""`): la
 *   línea dice lo que cambió y la fila desplegada, todo.
 */
type StepRecord = { row: string; failed: string; sum: string };

const STEP_RECORDS: Readonly<Record<string, StepRecord>> = {
  "calendar.create_event": {
    row: "Agendó un evento",
    failed: "No pudo agendar",
    sum: "Agendó",
  },
  "calendar.list_events": {
    row: "Miró tu agenda",
    failed: "No pudo mirar tu agenda",
    sum: "",
  },
  "calendar.update_event": {
    row: "Cambió un evento",
    failed: "No pudo cambiar el evento",
    sum: "Cambió",
  },
  "calendar.delete_event": {
    row: "Borró un evento",
    failed: "No pudo borrar el evento",
    sum: "Borró",
  },
  "task.create_task": {
    row: "Anotó una tarea",
    failed: "No pudo anotar",
    sum: "Anotó",
  },
  "task.list_tasks": {
    row: "Miró tus pendientes",
    failed: "No pudo mirar tus pendientes",
    sum: "",
  },
  "task.complete_task": {
    row: "Tachó una tarea",
    failed: "No pudo tachar la tarea",
    sum: "Tachó",
  },
  "task.delete_task": {
    row: "Borró una tarea",
    failed: "No pudo borrar la tarea",
    sum: "Borró",
  },
  "reminder.set": {
    row: "Programó un recordatorio",
    failed: "No pudo programar el recordatorio",
    sum: "Programó",
  },
  "reminder.list": {
    row: "Miró tus recordatorios",
    failed: "No pudo mirar tus recordatorios",
    sum: "",
  },
  "reminder.update": {
    row: "Cambió un recordatorio",
    failed: "No pudo cambiar el recordatorio",
    sum: "Cambió",
  },
  "reminder.cancel": {
    row: "Canceló un recordatorio",
    failed: "No pudo cancelar el recordatorio",
    sum: "Canceló",
  },
  "memory.add": {
    row: "Guardó un recuerdo",
    failed: "No pudo guardar el recuerdo",
    sum: "Guardó",
  },
  "memory.update": {
    row: "Actualizó un recuerdo",
    failed: "No pudo actualizar el recuerdo",
    sum: "Guardó",
  },
  "memory.search": {
    row: "Buscó en tu memoria",
    failed: "No pudo buscar en tu memoria",
    sum: "",
  },
  "memory.delete": {
    row: "Olvidó un recuerdo",
    failed: "No pudo olvidar el recuerdo",
    sum: "Olvidó",
  },
  "mode.switch": {
    row: "Cambió de modo",
    failed: "No pudo cambiar de modo",
    sum: "",
  },
};

/** Una tool que no está en el catálogo: es un paso, sin sumar a la línea. */
const UNKNOWN_STEP: StepRecord = {
  row: "Hizo un paso",
  failed: "No pudo hacer un paso",
  sum: "",
};

function recordOf(tool: string): StepRecord {
  return Object.hasOwn(STEP_RECORDS, tool) ? (STEP_RECORDS[tool] ?? UNKNOWN_STEP) : UNKNOWN_STEP;
}

/**
 * La fila de un paso en el registro desplegado. Uno que no llegó a terminar
 * (el turno se cortó con la tool corriendo) no se da por hecho.
 */
export function stepRow(step: TurnStep): string {
  const record = recordOf(step.tool);
  if (step.status === "error") return record.failed;
  if (step.status === "no_effect") return "No cambió nada";
  return step.status === "running" ? `${record.row}, sin confirmar` : record.row;
}

/**
 * Lo que cambió el turno, para la línea del registro: «Agendó 2», «1
 * falló». Solo suman los pasos que terminaron bien (`done`), por su `sum`, en
 * el orden en que corrieron; los que solo miran o no cambiaron nada no suman, los que seguían
 * corriendo (el turno se cortó) tampoco, y los que fallaron se cuentan al
 * final.
 */
export function stepsSummary(steps: readonly TurnStep[]): string[] {
  const counts = new Map<string, number>();
  let failed = 0;
  for (const step of steps) {
    if (step.status === "error") {
      failed += 1;
      continue;
    }
    if (step.status !== "done") continue;
    const record = recordOf(step.tool);
    if (record.sum === "") continue;
    counts.set(record.sum, (counts.get(record.sum) ?? 0) + 1);
  }
  const parts = [...counts].map(([sum, n]) => `${sum} ${n}`);
  if (failed > 0) parts.push(failed === 1 ? "1 falló" : `${failed} fallaron`);
  return parts;
}

/**
 * Cuánto trabajo tiene que haber para que el turno lleve registro: menos que
 * esto, sin pasos ni razonamiento, es una respuesta directa y no dice nada.
 */
export const RECORD_MIN_WORK_MS = 200;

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
 * `previo` es el texto de las vueltas anteriores (vacío con un backend que
 * retira el texto previo a cada tool, ADR-040): todo lo que había al llegar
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
