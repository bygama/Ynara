import type { Mode } from "@ynara/shared-schemas";
import type { ChatUiMessage } from "./store";

/**
 * La respuesta a la pregunta en `index`: el primer mensaje de assistant antes
 * de la próxima pregunta, o nada.
 */
function answerAt(messages: ChatUiMessage[], index: number): ChatUiMessage | undefined {
  for (const m of messages.slice(index + 1)) {
    if (m.role === "user") return undefined;
    if (m.role === "assistant") return m;
  }
  return undefined;
}

/**
 * Si el backend guardó el intercambio de una pregunta. No guarda nada si el
 * turno falló (la pregunta queda en `error`) ni si la IA no respondió
 * (`degraded`, ADR-027): contarlos haría olvidar un intercambio de más.
 */
function wasSaved(messages: ChatUiMessage[], index: number): boolean {
  const question = messages[index];
  if (question?.role !== "user" || question.status !== "done") return false;
  const answer = answerAt(messages, index);
  return answer?.status !== "degraded" && answer?.status !== "error";
}

/**
 * Cuántos turnos guardados tiene que olvidar el backend para volver a
 * preguntar desde `userMessageId`: esa pregunta y cada una de las que vinieron
 * después, si se guardaron (`wasSaved`). «Repetir» la última da 1; editar la
 * k-ésima pregunta desde el final da k. 0 si el mensaje no es una pregunta del
 * hilo.
 *
 * Es el valor de `drop_last_turns` del pedido al chat. Se calcula ANTES de
 * descartar los mensajes en el store local.
 */
export function turnsToDrop(messages: ChatUiMessage[], userMessageId: string): number {
  return savedExchanges(messages, userMessageId).length;
}

/** Los índices de las preguntas guardadas desde `userMessageId` hasta el final. */
function savedExchanges(messages: ChatUiMessage[], userMessageId: string): number[] {
  const from = messages.findIndex((m) => m.id === userMessageId && m.role === "user");
  if (from === -1) return [];
  const saved: number[] = [];
  for (let i = from; i < messages.length; i++) {
    if (wasSaved(messages, i)) saved.push(i);
  }
  return saved;
}

/**
 * Cómo volver a preguntar desde `userMessageId` (repetir o editar):
 *
 * - `replace`: se descarta lo que vino después y la pregunta sale en `mode`
 *   (el de la respuesta que se reemplaza), pidiéndole al backend que olvide
 *   `drop` turnos. Solo si todos esos turnos están en la sesión del backend
 *   actual (`currentBackendId`): `drop_last_turns` olvida en esa sesión.
 * - `append`: los turnos a olvidar están repartidos en más de una sesión del
 *   backend (una edición que cruza un cambio de modo en «Automático»).
 *   Olvidar en una sola contaría mal, así que no se olvida nada: la pregunta
 *   editada sale como un mensaje nuevo, al final, y el hilo queda como estaba.
 *
 * Una respuesta sin `backendSessionId` (guardada antes de que se anotara)
 * cuenta como de la sesión actual, como se trataba hasta ahora.
 */
export type ResendPlan =
  | { kind: "replace"; drop: number; mode: Mode | undefined }
  | { kind: "append" };

export function resendPlan(
  messages: ChatUiMessage[],
  userMessageId: string,
  currentBackendId: string | null,
): ResendPlan {
  const saved = savedExchanges(messages, userMessageId);
  const from = messages.findIndex((m) => m.id === userMessageId && m.role === "user");
  const mode = from === -1 ? undefined : answerAt(messages, from)?.mode;
  const elsewhere = saved.some((i) => {
    const id = answerAt(messages, i)?.backendSessionId;
    return id !== undefined && id !== currentBackendId;
  });
  if (elsewhere) return { kind: "append" };
  return { kind: "replace", drop: saved.length, mode };
}
