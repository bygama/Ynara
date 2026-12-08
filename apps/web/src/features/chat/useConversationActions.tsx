"use client";

import { MAX_PINNED_SESSIONS } from "@ynara/core/features/chat";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { ConversationSheet } from "./components/ConversationSheet";
import type { TitleFieldExit } from "./components/ConversationTitleField";
import { OPTIONS_ATTRIBUTE } from "./components/RowOptionsButton";
import { deleteConversation } from "./conversations";
import { draftIds, noDraftIds, subscribeToDrafts } from "./drafts";
import { useChatStore } from "./store";

/** El atributo que marca lo que abre cada fila: adonde vuelve el foco al renombrar con una tecla. */
export const ROW_ATTRIBUTE = "data-conversation";

export type ConversationActions = {
  /** La conversación cuya hoja de opciones está abierta. */
  menuId: string | null;
  /** Abre la hoja de una fila, con el nombre que muestra la fila. */
  openMenu: (sessionId: string, title: string, byKeyboard: boolean) => void;
  /** La conversación cuyo título se está editando en su fila. */
  renamingId: string | null;
  saveTitle: (sessionId: string, text: string) => void;
  endRename: (how: TitleFieldExit) => void;
  /** Las conversaciones con un borrador guardado (para marcar «Borrador»). */
  drafts: ReadonlySet<string>;
  /** La hoja de opciones: la monta la lista, una sola vez. */
  sheet: ReactNode;
};

/** El atributo de los botones «Nueva conversación» (la barra lateral y la tab Chat en móvil). */
export const NEW_CONVERSATION_ATTRIBUTE = "data-new-conversation";

/**
 * Lleva el foco, en el próximo frame (después de que se cierre la hoja), al
 * primero de los selectores que encuentre a la vista. El último recurso es el
 * título de la página, así el foco nunca cae en `body`.
 */
function focusLater(...selectors: string[]): void {
  requestAnimationFrame(() => {
    for (const selector of [...selectors, "h1"]) {
      // Uno oculto (el botón de la tab Chat es solo de móvil) no puede tomar el foco.
      const target = [...document.querySelectorAll<HTMLElement>(selector)].find(
        (el) => el.checkVisibility?.() ?? true,
      );
      if (target) {
        target.focus();
        return;
      }
    }
  });
}

/**
 * Lo que comparten las listas de conversaciones (`/chat` y «Recientes» de la
 * barra lateral): la hoja de opciones de una fila, renombrar en el lugar,
 * fijar y borrar. Borrar la conversación abierta (`currentId`) lleva a `/chat`
 * antes de borrarla.
 */
export function useConversationActions(currentId?: string): ConversationActions {
  const router = useRouter();
  const sessions = useChatStore((s) => s.sessions);
  const renameSession = useChatStore((s) => s.renameSession);
  const setSessionPinned = useChatStore((s) => s.setSessionPinned);
  const [menu, setMenu] = useState<{ id: string; title: string; instant: boolean } | null>(null);
  const menuId = menu?.id ?? null;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const drafts = useSyncExternalStore(subscribeToDrafts, draftIds, noDraftIds);

  const menuSession = menuId ? sessions[menuId] : undefined;
  const pinnedCount = Object.values(sessions).filter((s) => s.pinned).length;

  const endRename = (how: TitleFieldExit) => {
    const id = renamingId;
    setRenamingId(null);
    // Con una tecla, el foco vuelve a la fila; si el foco se fue, queda donde lo puso la persona.
    if (how === "key" && id) focusLater(`[${ROW_ATTRIBUTE}="${id}"]`);
  };

  const sheet = (
    <ConversationSheet
      conversation={
        menuSession && menu
          ? { id: menuSession.id, title: menu.title, pinned: Boolean(menuSession.pinned) }
          : null
      }
      canPin={pinnedCount < MAX_PINNED_SESSIONS}
      instant={menu?.instant ?? false}
      onClose={() => setMenu(null)}
      onRename={() => {
        setRenamingId(menuId);
        setMenu(null);
      }}
      onTogglePin={() => {
        if (menuSession) setSessionPinned(menuSession.id, !menuSession.pinned);
        setMenu(null);
        // La fila cambia de grupo (se monta de nuevo): el foco va a su «⋯» nuevo.
        if (menuId) focusLater(`[${OPTIONS_ATTRIBUTE}="${menuId}"]`);
      }}
      onDelete={() => {
        const id = menuId;
        setMenu(null);
        if (!id) return;
        if (id === currentId) router.replace("/chat");
        deleteConversation(id);
        // La fila ya no está: el foco va a la primera conversación que quede o,
        // si era la última, a «Nueva conversación».
        focusLater(`[${ROW_ATTRIBUTE}]`, `[${NEW_CONVERSATION_ATTRIBUTE}]`);
      }}
    />
  );

  return {
    menuId,
    openMenu: (id, title, byKeyboard) => setMenu({ id, title, instant: byKeyboard }),
    renamingId,
    saveTitle: (sessionId, text) => {
      renameSession(sessionId, text);
    },
    endRename,
    drafts,
    sheet,
  };
}
