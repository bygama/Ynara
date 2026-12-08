import { AUTO_MODE, type ChatRequest, type Mode } from "@ynara/shared-schemas";
import type { ChatSessionMeta } from "./store";

/**
 * Con qué `mode` y qué `session_id` sale un turno (ADR-035).
 *
 * - En «Automático» sale con `"auto"` y el `session_id` que haya: si el backend
 *   elige otro modo, abre otra sesión y devuelve su id, que el mapeo local
 *   adopta. La conversación local sigue siendo una.
 * - Con «Automático» apagado (`autoEnabled: false`), una conversación que
 *   estaba en «Automático» sale en el modo de su última respuesta.
 * - Con `mode` (repetir, editar, seguir una respuesta) sale en ese modo, nunca
 *   en `"auto"`: el clasificador podría elegir otro y abrir una sesión sin la
 *   respuesta que se repite o se sigue.
 * - Un modo explícito distinto del de la sesión del backend (`session.mode`)
 *   sale sin `session_id`: el backend abre una en ese modo, en vez del 409.
 *
 * `backendSessionId` es el id de la sesión del backend que sigue la
 * conversación, o `null` si todavía no hay.
 */
export function chatTurnTarget(
  session: Pick<ChatSessionMeta, "mode" | "requestMode">,
  backendSessionId: string | null,
  opts: { autoEnabled: boolean; mode?: Mode | undefined },
): Pick<ChatRequest, "mode" | "session_id"> {
  const wanted = opts.mode ?? session.requestMode ?? session.mode;
  if (wanted === AUTO_MODE) {
    return opts.autoEnabled
      ? { mode: AUTO_MODE, session_id: backendSessionId }
      : { mode: session.mode, session_id: backendSessionId };
  }
  return { mode: wanted, session_id: wanted === session.mode ? backendSessionId : null };
}
