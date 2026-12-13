"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { useToast } from "@/components/kit/ToastStack";
import { groupConversations } from "../conversationGroups";
import { conversationTitle } from "../sessionTitle";
import { useChatStore } from "../store";
import { deleteWithUndo } from "./deleteWithUndo";

/** Lo que dice el aviso al borrar una charla. */
export const DELETED_TOAST = "Conversación borrada. Lo que Ynara guardó de ella queda en Memoria.";

type Props = {
  open: boolean;
  onClose: () => void;
  /** La conversación abierta: borrarla lleva al inicio del chat. */
  currentId?: string;
};

/**
 * El historial de conversaciones (demo `chat.js → historySheet`), agrupado por
 * cuándo se tocó cada una. Borrar es al toque y el aviso ofrece deshacer; el foco
 * pasa a la fila siguiente (o a la anterior). Sin charlas, lo dice.
 */
export function HistorySheet({ open, onClose, currentId }: Props) {
  const router = useRouter();
  const toast = useToast();
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const [now] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);

  const withMessages = Object.values(sessions).filter((s) => (messages[s.id]?.length ?? 0) > 0);
  const groups = groupConversations(withMessages, now);

  const remove = (id: string) => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
    const at = rows.findIndex((r) => r.dataset.row === id);
    // El foco pasa a la fila siguiente (o a la anterior); si era la última, a
    // «Cerrar» de la hoja, así no cae en el <body>.
    const focusTo =
      (rows[at + 1] ?? rows[at - 1])?.querySelector<HTMLElement>("a") ??
      listRef.current?.closest("dialog")?.querySelector<HTMLElement>('[aria-label="Cerrar"]');
    const wasOpen = id === currentId;
    if (wasOpen) router.replace("/chat");
    const { undo, forget } = deleteWithUndo(id);
    if (focusTo) requestAnimationFrame(() => focusTo.focus());
    toast(DELETED_TOAST, {
      action: {
        label: "Deshacer",
        run: () => {
          undo();
          if (wasOpen) router.push(`/chat/${id}`);
        },
      },
      // Vencido (o desalojado por otro aviso), ya no se deshace: se suelta la foto.
      onExpire: forget,
    });
  };

  return (
    <DragSheet open={open} onClose={onClose} title="Conversaciones" className="y-chat-history">
      {groups.length === 0 ? (
        <div className="y-empty">
          <b>Sin conversaciones</b>
          Empezá una y va a aparecer acá.
        </div>
      ) : (
        <div ref={listRef}>
          {groups.map((group) => (
            <section key={group.title} className="y-section" aria-label={group.title}>
              <h3 className="y-section-title">{group.title}</h3>
              <div className="y-rows">
                {group.items.map(({ session, when }) => {
                  const title = conversationTitle(session, messages[session.id]) ?? "Conversación";
                  return (
                    <div key={session.id} className="y-chat-history-row" data-row={session.id}>
                      <Link
                        href={`/chat/${session.id}`}
                        className="y-row"
                        aria-current={session.id === currentId ? "page" : undefined}
                        onClick={onClose}
                      >
                        <span className="y-row-title">{title}</span>
                        <span className="y-row-sub">
                          {session.id === currentId ? `Estás acá · ${when}` : when}
                        </span>
                      </Link>
                      <button
                        type="button"
                        className="y-icon-btn"
                        aria-label={`Borrar «${title}»`}
                        title="Borrar"
                        onClick={() => remove(session.id)}
                      >
                        <KitIcon name="borrar" size={18} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </DragSheet>
  );
}
