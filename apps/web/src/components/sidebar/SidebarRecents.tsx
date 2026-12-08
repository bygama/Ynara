"use client";

import Link from "next/link";
import { useId } from "react";
import { ConversationTitleField } from "@/features/chat/components/ConversationTitleField";
import { DraftMark } from "@/features/chat/components/DraftMark";
import { RowOptionsButton } from "@/features/chat/components/RowOptionsButton";
import { conversationTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { ROW_ATTRIBUTE, useConversationActions } from "@/features/chat/useConversationActions";
import { cn } from "@/lib/cn";
import { SIDEBAR_ROW, SIDEBAR_ROW_ACTIVE, sidebarRailHidden } from "./styles";

/** El nombre de la conversación abierta que todavía no tiene título ni preguntas. */
const NEW_CONVERSATION = "Nueva conversación";

/** Cuántas conversaciones no fijadas entran en la barra. El resto vive en `/chat`. */
export const RECENTS_LIMIT = 6;

export type Recent = { id: string; title: string; pinned: boolean };

/**
 * Las conversaciones de la barra, de la misma fuente que la lista de `/chat`
 * (`useChatStore`, por `updatedAt`) y con el mismo título
 * (`conversationTitle`): primero las fijadas (todas, son cinco como mucho) y
 * después las últimas seis. Las que todavía no tienen mensajes no se listan,
 * salvo la que está abierta. En `/chat` no hay ninguna: la página ya las lista.
 */
export function useRecents(pathname: string): Recent[] {
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  if (pathname === "/chat") return [];

  const listed = Object.values(sessions)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((s) => {
      const title = conversationTitle(s, messages[s.id]);
      const pinned = Boolean(s.pinned);
      if (title) return [{ id: s.id, title, pinned }];
      return pathname === `/chat/${s.id}` ? [{ id: s.id, title: NEW_CONVERSATION, pinned }] : [];
    });
  return [
    ...listed.filter((r) => r.pinned),
    ...listed.filter((r) => !r.pinned).slice(0, RECENTS_LIMIT),
  ];
}

/**
 * «Recientes» de la barra lateral, con las fijadas arriba. Con alguna fijada,
 * los dos grupos llevan su título a la vista; sin ninguna, la lista se explica
 * sola y su título es solo para lectores de pantalla. Sin color de modo. Cada
 * fila tiene su «⋯» (renombrar, fijar, borrar) y, si quedó algo escrito sin
 * mandar en otra conversación, «Borrador». En el riel no se ven
 * (`sidebarRailHidden`) e `inert` las saca del foco y del árbol accesible.
 */
export function SidebarRecents({
  recents,
  pathname,
  rail,
}: {
  recents: Recent[];
  pathname: string;
  rail: boolean;
}) {
  const current = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : undefined;
  const actions = useConversationActions(current);
  const pinned = recents.filter((r) => r.pinned);
  const rest = recents.filter((r) => !r.pinned);
  if (recents.length === 0) return actions.sheet;

  return (
    <div
      inert={rail}
      aria-hidden={rail || undefined}
      className={cn("flex flex-col gap-4", sidebarRailHidden)}
    >
      <RecentsGroup title="Fijadas" shown recents={pinned} current={current} actions={actions} />
      <RecentsGroup
        title="Recientes"
        shown={pinned.length > 0}
        recents={rest}
        current={current}
        actions={actions}
      />
      {actions.sheet}
    </div>
  );
}

function RecentsGroup({
  title,
  shown,
  recents,
  current,
  actions,
}: {
  title: string;
  /** El título se ve; si no, es solo para lectores de pantalla. */
  shown: boolean;
  recents: Recent[];
  current: string | undefined;
  actions: ReturnType<typeof useConversationActions>;
}) {
  const headingId = useId();
  if (recents.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col">
      <h2
        id={headingId}
        className={shown ? "px-2 pb-1 text-body-sm text-[var(--color-ink-soft)]" : "sr-only"}
      >
        {title}
      </h2>
      <ul className="flex flex-col">
        {recents.map((r) => {
          const active = r.id === current;
          return (
            <li key={r.id} className="group/row relative flex items-center">
              {actions.renamingId === r.id ? (
                <ConversationTitleField
                  value={r.title === NEW_CONVERSATION ? "" : r.title}
                  placeholder={NEW_CONVERSATION}
                  onSave={(text) => actions.saveTitle(r.id, text)}
                  onExit={actions.endRename}
                  className="mr-8 h-8 text-body-sm pointer-coarse:h-11"
                />
              ) : (
                <Link
                  href={`/chat/${r.id}`}
                  {...{ [ROW_ATTRIBUTE]: r.id }}
                  aria-current={active ? "page" : undefined}
                  title={r.title}
                  className={cn(
                    SIDEBAR_ROW,
                    "w-full pr-9 text-[var(--color-ink-soft)]",
                    active && SIDEBAR_ROW_ACTIVE,
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{r.title}</span>
                  {r.pinned ? <span className="sr-only">, fijada</span> : null}
                  {/* La abierta no: su borrador está a la vista, en el campo. */}
                  {!active && actions.drafts.has(r.id) ? <DraftMark /> : null}
                </Link>
              )}
              <RowOptionsButton
                id={r.id}
                title={r.title}
                open={actions.menuId === r.id}
                onOpen={(byKeyboard) => actions.openMenu(r.id, r.title, byKeyboard)}
                className="absolute right-1"
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
