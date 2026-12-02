import type { ChatUiMessage } from "./store";

/**
 * Qué se lee en voz alta después de un turno hablado: el texto de la respuesta
 * a `userMessageId`, solo si el stream cerró con un `done` real y no quedó
 * degradado.
 *
 * - `finishReason === null`: el stream terminó sin `done` (error, cancelación o
 *   un corte). El store puede haber dejado el turno en "done" igual, con el
 *   texto truncado: no se lee como si estuviera completo.
 * - `"degraded"`: la IA no está disponible (ADR-027); la UI muestra un aviso,
 *   no hay respuesta que leer.
 * - Un turno en error o cancelado no tiene status "done".
 */
export function spokenReply(
  messages: ChatUiMessage[],
  userMessageId: string,
  finishReason: string | null,
): string | null {
  if (finishReason === null || finishReason === "degraded") return null;
  const index = messages.findIndex((m) => m.id === userMessageId);
  if (index === -1) return null;
  const reply = messages.slice(index + 1).find((m) => m.role === "assistant");
  if (reply?.status !== "done" || !reply.text.trim()) return null;
  return reply.text;
}
