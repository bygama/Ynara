import { type ChatAccount, createChatStore } from "@ynara/core/features/chat";
import { clientStorage } from "@/lib/clientStorage";
import { useUserStore } from "@/stores/user";

// Instancia web del store de chat (ADR-012): la lógica vive en @ynara/core; acá
// se inyecta el storage SSR-safe sobre localStorage. Se mantiene el import
// `@/features/chat/store` (y los `../store` relativos) como superficie estable.
// Las charlas llevan dueño: la cuenta de esta pestaña, contra la que quedó guardada (otra
// pestaña pudo cambiarla sin que el aviso haya llegado).
export const chatAccount: ChatAccount = {
  current: () => useUserStore.getState().userId,
  saved: savedUserId,
};
export const useChatStore = createChatStore(clientStorage, chatAccount);

function savedUserId(): string | null {
  try {
    const raw = clientStorage.getItem("ynara.user") as string | null;
    return (raw && (JSON.parse(raw) as { state?: { userId?: string } }).state?.userId) || null;
  } catch {
    return null;
  }
}

export type {
  ChatMessageStatus,
  ChatSessionMeta,
  ChatStreamStatus,
  ChatUiMessage,
  TurnActivity,
} from "@ynara/core/features/chat";
