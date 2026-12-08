import type { ChatUiMessage } from "./store";

/**
 * Título de una conversación: lo primero que dijo la persona, sin espacios de
 * más. `null` si todavía no dijo nada (cada lista elige su texto para ese caso).
 * Lo comparten la barra lateral («Recientes») y las tarjetas de `/chat`, así una
 * conversación se llama igual en los dos lugares.
 */
export function sessionTitle(messages: readonly ChatUiMessage[] | undefined): string | null {
  const first = messages?.find((m) => m.role === "user" && m.text.trim());
  return first ? first.text.trim() : null;
}

/**
 * Cómo se llama una conversación en las listas: el título que le puso la
 * persona o, si no le puso ninguno, su primera pregunta (`null` si todavía no
 * hay ninguna de las dos).
 */
export function conversationTitle(
  session: { title?: string | undefined },
  messages: readonly ChatUiMessage[] | undefined,
): string | null {
  return session.title ?? sessionTitle(messages);
}
