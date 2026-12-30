import { AUTO_MODE, type ChatRequest, type Mode } from "@ynara/shared-schemas";
import type { ChatSessionMeta, ChatUiMessage } from "./store";

/**
 * Con qué `mode` y qué `session_id` sale un turno (ADR-035).
 *
 * - En «Automático» sale con `"auto"` y el `session_id` que haya: si el backend
 *   elige otro modo, abre otra sesión y devuelve su id, que el mapeo local
 *   adopta. La conversación local sigue siendo una. Repetir, editar, seguir una
 *   respuesta y mandar de nuevo también salen en `"auto"`, no en el modo de la
 *   respuesta: con un modo explícito el backend arma el prompt de un modo
 *   elegido a mano, que no es el de los turnos de la sesión (pierde la caché del
 *   proveedor y dice otra cosa ante un pedido de agendar, ADR-038 D3). Un
 *   reemplazo (`drop_last_turns`) con `session_id` sigue en el modo de esa
 *   sesión sin clasificar; un turno nuevo se clasifica como cualquier otro.
 *   Un reintento (`replace_stopped`) sigue en ese modo solo si el turno quedó
 *   guardado: si no hay qué reemplazar es un mensaje nuevo, y puede volver con
 *   otra sesión y otro modo, que se adoptan igual.
 *   La excepción es `pinned` («Seguir»): sale en `mode`, el de la respuesta
 *   que sigue, porque el clasificador vería solo «Seguí» y podría llevarlo a
 *   otro modo sin la respuesta (una de Bienestar, sin su contexto).
 * - Con «Automático» apagado (`autoEnabled: false`), una conversación que
 *   estaba en «Automático» sale en el modo de su última respuesta, o en `mode`.
 * - Fuera de «Automático», con `mode` (repetir, editar, seguir una respuesta)
 *   sale en ese modo.
 * - Un modo explícito distinto del de la sesión del backend (`session.mode`)
 *   sale sin `session_id`: el backend abre una en ese modo, en vez del 409.
 *
 * `backendSessionId` es el id de la sesión del backend que sigue la
 * conversación, o `null` si todavía no hay.
 */
export function chatTurnTarget(
  session: Pick<ChatSessionMeta, "mode" | "requestMode">,
  backendSessionId: string | null,
  opts: { autoEnabled: boolean; mode?: Mode | undefined; pinned?: boolean },
): Pick<ChatRequest, "mode" | "session_id"> {
  const pinned = opts.pinned === true && opts.mode !== undefined;
  if (session.requestMode === AUTO_MODE && opts.autoEnabled && !pinned) {
    return { mode: AUTO_MODE, session_id: backendSessionId };
  }
  const wanted = opts.mode ?? session.requestMode ?? session.mode;
  if (wanted === AUTO_MODE) return { mode: session.mode, session_id: backendSessionId };
  return { mode: wanted, session_id: wanted === session.mode ? backendSessionId : null };
}

/**
 * Si mandar otra vez la pregunta `messageId` a la sesión `sessionId` del backend tiene que
 * reemplazar el turno que quedó allá (`replace_stopped`). Solo si va a la sesión que dice su
 * marca y nada vino después, fuera de lo que se llegó a leer de esa respuesta.
 *
 * El backend compara nada más que el texto del último intercambio. Si no se sabe si el pedido
 * llegó (`resendUnsure`) y la pregunta de antes decía lo mismo («Sí», «Sí»), reemplazar podría
 * borrar esa: sale como un mensaje cualquiera, y a lo sumo queda dos veces.
 */
export function replacesOnResend(
  list: readonly ChatUiMessage[],
  messageId: string,
  sessionId: string | null | undefined,
): boolean {
  const at = list.findIndex((m) => m.id === messageId);
  const question = list[at];
  if (question?.replaceOnResend === undefined || question.replaceOnResend !== sessionId) {
    return false;
  }
  if (!list.slice(at + 1).every((m) => m.role === "assistant" && m.status === "error")) {
    return false;
  }
  if (!question.resendUnsure) return true;
  // La última que se contestó y las que fallaron después: cualquiera pudo ser la de allá.
  for (const m of list.slice(0, at).reverse()) {
    if (m.role !== "user") continue;
    if (m.text === question.text) return false;
    if (m.status === "done") return true;
  }
  return true;
}
