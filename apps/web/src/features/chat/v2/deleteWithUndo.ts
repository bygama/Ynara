import { useBackendSessionStore } from "../backendSessions";
import { deleteConversation, undelete } from "../conversations";
import { readDraft, saveDraft } from "../drafts";
import { type ChatUiMessage, useChatStore } from "../store";

/**
 * Lo que vuelve al deshacer: lo que estaba en camino al borrar ya se cortó (el
 * stream se cancela al irse de la charla), así que se asienta como en la
 * rehidratación del store: el lugar vacío de una respuesta se va y lo que estaba
 * enviándose o llegando queda en error, con su «Reintentar». Sin lo efímero.
 */
export function settleRestored(messages: readonly ChatUiMessage[]): ChatUiMessage[] {
  return messages
    .filter((m) => !(m.role === "assistant" && m.status === "streaming" && m.text === ""))
    .map((m) => {
      const { activity: _activity, workFrom: _workFrom, ...rest } = m;
      return m.status === "streaming" || m.status === "sending"
        ? { ...rest, status: "error" as const }
        : rest;
    });
}

/**
 * Borra una conversación de este dispositivo y devuelve cómo traerla de vuelta
 * («Deshacer» del aviso). Como el resto de los borrados del diseño nuevo, se
 * borra al toque y el aviso ofrece deshacer (demo `chat.js → historySheet`).
 *
 * El borrado es local (el backend no borra sesiones: lo que Ynara ya guardó
 * queda en Memoria), así que deshacer es volver a poner lo mismo: la sesión, sus
 * mensajes, el id del backend que la sigue y el borrador. La foto vive solo en
 * memoria mientras dura el aviso; no se escribe en ningún lado.
 */
export function deleteWithUndo(sessionId: string): () => void {
  const state = useChatStore.getState();
  const session = state.sessions[sessionId];
  const messages = state.messages[sessionId];
  const backendId = useBackendSessionStore.getState().getBackendSessionId(sessionId);
  const draft = readDraft(sessionId);
  deleteConversation(sessionId);
  let restored = false;
  return () => {
    // Un segundo «Deshacer» (o uno después de recrearla) no hace nada.
    if (!session || restored || useChatStore.getState().sessions[sessionId]) return;
    restored = true;
    undelete(sessionId);
    useChatStore.setState((s) => ({
      sessions: { ...s.sessions, [sessionId]: session },
      messages: { ...s.messages, [sessionId]: settleRestored(messages ?? []) },
    }));
    if (backendId) useBackendSessionStore.getState().setBackendSessionId(sessionId, backendId);
    if (draft) saveDraft(sessionId, draft);
  };
}
