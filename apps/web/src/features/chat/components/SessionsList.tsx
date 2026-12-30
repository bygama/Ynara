"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { MODE_BY_ID } from "@/components/ui/modes";
import { groupConversations } from "@/features/chat/conversationGroups";
import { conversationTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { ROW_ATTRIBUTE, useConversationActions } from "@/features/chat/useConversationActions";
import { unfinishedMark } from "@/features/chat/v2/recents";
import { ConversationTitleField } from "./ConversationTitleField";
import { DraftMark } from "./DraftMark";
import { RowOptionsButton } from "./RowOptionsButton";

/** El título de una conversación sin título ni preguntas todavía. */
const EMPTY_TITLE = "Conversación vacía";

/**
 * Las conversaciones de la tab Chat, agrupadas por día (`groupConversations`):
 * «Fijadas» arriba, después «Hoy», «Ayer», «Esta semana» y un grupo por mes.
 * Cada fila: el nodo del modo + el título (el que le puso la persona o su
 * primera pregunta) + cuándo; si dejó algo escrito sin mandar, «Borrador» en
 * lugar de cuándo. El «⋯» abre la hoja para renombrar, fijar o borrar.
 * Devuelve null si no hay conversaciones (la landing muestra solo «empezar
 * una nueva»). Espeja el `SessionsList` de mobile con primitives web.
 */
export function SessionsList() {
  const router = useRouter();
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const actions = useConversationActions();
  // La hora con que se arman los grupos: la del montaje. Un «Hoy» que pasa a
  // «Ayer» con la pantalla abierta se acomoda en la próxima visita.
  const [now] = useState(() => Date.now());
  const baseId = useId();

  const groups = groupConversations(Object.values(sessions), now);
  if (groups.length === 0) return null;

  return (
    <div className="flex flex-col gap-6">
      {groups.map((group, index) => (
        <div key={group.title} className="flex flex-col gap-2">
          <h2 id={`${baseId}-${index}`} className="px-2 text-caption text-[var(--color-ink-soft)]">
            {group.title}
          </h2>
          {/* Filas planas con un filete entre ellas (skill ynara-interfaz §2): una
              lista, no una pila de tarjetas. */}
          <ul
            aria-labelledby={`${baseId}-${index}`}
            className="flex flex-col divide-y divide-[var(--color-border)]"
          >
            {group.items.map(({ session, when }) => {
              const title = conversationTitle(session, messages[session.id]) ?? EMPTY_TITLE;
              const draft = actions.drafts.has(session.id);
              return (
                <li
                  key={session.id}
                  className="group/row relative flex items-center transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:bg-[var(--color-fill-hover)] active:bg-[var(--color-fill-hover)] active:duration-0"
                >
                  {actions.renamingId === session.id ? (
                    <div className="flex min-w-0 flex-1 items-center gap-4 py-4 pr-10 pl-2">
                      <ModeNode mode={session.mode} />
                      <ConversationTitleField
                        value={conversationTitle(session, messages[session.id]) ?? ""}
                        placeholder={EMPTY_TITLE}
                        onSave={(text) => actions.saveTitle(session.id, text)}
                        onExit={actions.endRename}
                        className="-my-1 -ml-1 px-1 py-1 text-body"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      {...{ [ROW_ATTRIBUTE]: session.id }}
                      onClick={() => router.push(`/chat/${session.id}`)}
                      className="flex min-w-0 flex-1 touch-manipulation items-center gap-4 py-4 pr-10 pl-2 text-left"
                    >
                      {/* Marca + título + un dato: el nodo lleva el color del modo. */}
                      <ModeNode mode={session.mode} />
                      <span
                        title={title}
                        className="min-w-0 flex-1 truncate text-body text-[var(--color-ink)]"
                      >
                        {title}
                      </span>
                      {session.pinned ? <span className="sr-only">, fijada</span> : null}
                      {draft ? (
                        <DraftMark />
                      ) : (
                        <span className="shrink-0 text-body-sm tabular-nums text-[var(--color-ink-soft)]">
                          {unfinishedMark(messages[session.id]) ?? when}
                        </span>
                      )}
                    </button>
                  )}
                  <RowOptionsButton
                    id={session.id}
                    title={title}
                    open={actions.menuId === session.id}
                    onOpen={(byKeyboard) => actions.openMenu(session.id, title, byKeyboard)}
                    className="absolute right-2"
                  />
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {actions.sheet}
    </div>
  );
}

function ModeNode({ mode }: { mode: keyof typeof MODE_BY_ID }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-[var(--radius-pill)]"
      style={{ backgroundColor: MODE_BY_ID[mode].markVar }}
    />
  );
}
