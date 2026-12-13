import { useBackendSessionStore } from "./backendSessions";
import { discardDraft } from "./drafts";
import { useChatStore } from "./store";

/**
 * Conversaciones borradas en esta pestaña. La pantalla de conversación, si
 * su sesión desaparece, manda a Hoy con «no encontrada» (`ChatRoute`); cuando
 * la borró la persona, no: quien borra ya la lleva a `/chat`.
 */
const deleted = new Set<string>();

/** «Deshacer» un borrado: la conversación vuelve y deja de contar como borrada. */
export function undelete(sessionId: string): void {
  deleted.delete(sessionId);
}

/** Si la conversación la borró la persona en esta pestaña. */
export function wasDeleted(sessionId: string): boolean {
  return deleted.has(sessionId);
}

/**
 * Borra una conversación de este dispositivo: la sesión y sus mensajes, su
 * borrador y el id del backend que tenía asociado. El backend no tiene un
 * borrado de sesiones (solo `close`, que además consolida la memoria), así que
 * no se le pide nada: lo que Ynara ya guardó queda en Memoria.
 */
export function deleteConversation(sessionId: string): void {
  deleted.add(sessionId);
  discardDraft(sessionId);
  useBackendSessionStore.getState().forgetBackendSessionId(sessionId);
  useChatStore.getState().deleteSession(sessionId);
}
