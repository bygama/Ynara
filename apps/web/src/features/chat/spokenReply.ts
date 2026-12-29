import { CHAT_STOPPED_CODE, chatPausedCopy } from "@ynara/shared-schemas";
import { failureText } from "./components/TurnFailure";
import type { ChatUiMessage } from "./store";
import { LONG_WAIT_SECONDS } from "./useRetryCountdown";

/** Los `finish_reason` de una respuesta completa, que se puede leer entera. */
const READABLE: ReadonlySet<string> = new Set(["stop"]);

/**
 * Qué se lee en voz alta después de un turno hablado: el texto de la respuesta
 * a `userMessageId`, solo si el stream cerró con un `done` real que dice que la
 * respuesta está completa.
 *
 * - `finishReason === null`: el stream terminó sin `done` (error, cancelación o
 *   un corte). El store puede haber dejado el turno en "done" igual, con el
 *   texto truncado: no se lee como si estuviera completo.
 * - Solo se lee lo que está en `READABLE`. Queda afuera `"degraded"` (la IA no
 *   está disponible, ADR-027), `"length"` (cortada por largo),
 *   `"max_iterations"` y cualquier motivo nuevo hasta que alguien lo sume.
 * - Un turno en error o cancelado no tiene status "done".
 */
export function spokenReply(
  messages: ChatUiMessage[],
  userMessageId: string,
  finishReason: string | null,
): string | null {
  if (finishReason === null || !READABLE.has(finishReason)) return null;
  const index = messages.findIndex((m) => m.id === userMessageId);
  if (index === -1) return null;
  const reply = messages.slice(index + 1).find((m) => m.role === "assistant");
  if (reply?.status !== "done" || !reply.text.trim()) return null;
  return reply.text;
}

/** Una respuesta que llegó a medias: se lee en el chat. */
export const PARTIAL_REPLY = "La respuesta quedó cortada.";

/**
 * Por qué un turno hablado no se lee en voz alta, para decirlo en la pantalla de
 * voz (en el chat ya se ve en el hilo): la IA no está disponible, el tope del día,
 * un fallo o una respuesta a medias. `null` si no hay nada que explicar: se lee
 * entera, o la detuvo la persona.
 */
export function unspokenReason(
  messages: ChatUiMessage[],
  userMessageId: string,
  finishReason: string | null,
): { code: string; message: string } | null {
  if (spokenReply(messages, userMessageId, finishReason) !== null) return null;
  const index = messages.findIndex((m) => m.id === userMessageId);
  const question = messages[index];
  if (!question) return null;
  const answer = messages.slice(index + 1).find((m) => m.role === "assistant");
  if (finishReason === "degraded" || answer?.status === "degraded") {
    return { code: "chat_paused", message: chatPausedCopy() };
  }
  if (question.status === "error" || answer?.status === "error") {
    const code = question.errorCode ?? answer?.errorCode;
    if (code === CHAT_STOPPED_CODE) return null;
    const { retryAt } = question;
    const long = retryAt !== undefined && retryAt - Date.now() > LONG_WAIT_SECONDS * 1000;
    return { code: code ?? "chat_error", message: failureText(code, retryAt, long) };
  }
  return answer?.status === "done" ? { code: "chat_partial", message: PARTIAL_REPLY } : null;
}
