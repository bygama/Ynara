import type { ChatUiMessage } from "./store";

/**
 * Cuántos turnos guardados tiene que olvidar el backend para volver a
 * preguntar desde `userMessageId`: esa pregunta y cada una de las que vinieron
 * después, si llegaron a guardarse (las que fallaron no). «Repetir» la última
 * da 1; editar la k-ésima pregunta desde el final da k. 0 si el mensaje no es
 * una pregunta del hilo.
 *
 * Es el valor de `drop_last_turns` del pedido al chat. Se calcula ANTES de
 * descartar los mensajes en el store local.
 */
export function turnsToDrop(messages: ChatUiMessage[], userMessageId: string): number {
  const from = messages.findIndex((m) => m.id === userMessageId && m.role === "user");
  if (from === -1) return 0;
  return messages.slice(from).filter((m) => m.role === "user" && m.status === "done").length;
}
