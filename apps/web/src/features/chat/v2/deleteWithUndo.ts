import { useBackendSessionStore } from "../backendSessions";
import { deleteConversation, undelete } from "../conversations";
import { readDraft, saveDraft } from "../drafts";
import { stopTurn } from "../liveTurns";
import { type ChatSessionMeta, type ChatUiMessage, useChatStore } from "../store";

/**
 * Lo que vuelve al deshacer: si algo quedó en camino al borrar, ya no llega, así
 * que se asienta como en la rehidratación del store: el lugar vacío de una respuesta se va y lo que estaba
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
 * memoria mientras dura el aviso; no se escribe en ningún lado, y `forget` (el
 * `onExpire` del aviso) la suelta al vencer.
 *
 * Se borra al toque y no al vencer el aviso a propósito: si la pestaña se cierra
 * o la persona se va antes, la charla ya está borrada, que es lo que pidió. Un
 * borrado diferido necesitaría esconderla mientras tanto y cubrir `pagehide` y
 * la salida de la pantalla para no dejarla viva en el almacenamiento.
 */
export function deleteWithUndo(sessionId: string): { undo: () => void; forget: () => void } {
  // Con una respuesta en camino, primero se detiene: al deshacer, vuelve como una
  // detenida por la persona, para seguirla o mandar la pregunta de nuevo.
  stopTurn(sessionId);
  const state = useChatStore.getState();
  let snapshot: {
    session: ChatSessionMeta;
    messages: ChatUiMessage[];
    backendId: string | null;
    draft: string;
  } | null = state.sessions[sessionId]
    ? {
        session: state.sessions[sessionId],
        messages: state.messages[sessionId] ?? [],
        backendId: useBackendSessionStore.getState().getBackendSessionId(sessionId),
        draft: readDraft(sessionId),
      }
    : null;
  deleteConversation(sessionId);
  const undo = () => {
    // Un segundo «Deshacer», uno después de vencer el aviso o uno con la charla
    // recreada no hacen nada.
    const taken = snapshot;
    snapshot = null;
    if (!taken || useChatStore.getState().sessions[sessionId]) return;
    const { session, messages, backendId, draft } = taken;
    undelete(sessionId);
    useChatStore.setState((s) => ({
      sessions: { ...s.sessions, [sessionId]: session },
      messages: { ...s.messages, [sessionId]: settleRestored(messages) },
    }));
    if (backendId) useBackendSessionStore.getState().setBackendSessionId(sessionId, backendId);
    if (draft) saveDraft(sessionId, draft);
  };
  // Venció el aviso: ya no se puede deshacer y la foto (con el texto de la charla)
  // se suelta en ese momento, no cuando el recolector quiera.
  const forget = () => {
    snapshot = null;
  };
  return { undo, forget };
}
