"use client";

import {
  MAX_PERSISTED_MESSAGES_PER_SESSION,
  MAX_PERSISTED_SESSIONS,
  MAX_PINNED_SESSIONS,
} from "@ynara/core/features/chat";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { useToast } from "@/components/kit/ToastStack";
import { ConversationTitleField } from "../components/ConversationTitleField";
import { groupConversations } from "../conversationGroups";
import { draftIds, noDraftIds, subscribeToDrafts } from "../drafts";
import { jumpToMessage } from "../messageJump";
import { MIN_QUERY, searchChats } from "../searchChats";
import { conversationTitle } from "../sessionTitle";
import { useChatStore } from "../store";
import { deleteWithUndo } from "./deleteWithUndo";
import { unfinishedMark } from "./recents";

/** Lo que dice el aviso al borrar una charla. */
export const DELETED_TOAST = "Charla borrada. Lo que Ynara guardó de ella queda en Memoria.";

/** Desde cuántas charlas guardadas se avisa que las más viejas se van a ir. */
const NEAR_LIMIT = MAX_PERSISTED_SESSIONS - 5;

/** Con cuántas charlas ya conviene buscar. */
const SEARCH_FROM = 2;

type Props = {
  open: boolean;
  onClose: () => void;
  /** La conversación abierta: borrarla lleva al inicio del chat. */
  currentId?: string;
};

/**
 * El historial de charlas (demo `chat.js → historySheet`), agrupado por cuándo se tocó
 * cada una, con las fijadas arriba. Se busca por el título y por lo que se dijo: tocar un
 * resultado abre la charla en ese mensaje. «⋯» abre las opciones de una fila (cambiarle
 * el nombre, fijarla). Borrar es al toque y el aviso ofrece deshacer; el foco pasa a la
 * fila siguiente (o a la anterior). Cerca del tope de charlas guardadas, lo dice.
 */
export function HistorySheet({ open, onClose, currentId }: Props) {
  return (
    <DragSheet open={open} onClose={onClose} title="Charlas" className="y-chat-history">
      <History onClose={onClose} currentId={currentId} />
    </DragSheet>
  );
}

function History({ onClose, currentId }: { onClose: () => void; currentId?: string | undefined }) {
  const router = useRouter();
  const toast = useToast();
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const renameSession = useChatStore((s) => s.renameSession);
  const setSessionPinned = useChatStore((s) => s.setSessionPinned);
  const drafts = useSyncExternalStore(subscribeToDrafts, draftIds, noDraftIds);
  const [now] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  const [optionsId, setOptionsId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const withMessages = useMemo(
    () => Object.values(sessions).filter((s) => (messages[s.id]?.length ?? 0) > 0),
    [sessions, messages],
  );
  const groups = groupConversations(withMessages, now);
  const canPin = withMessages.filter((s) => s.pinned).length < MAX_PINNED_SESSIONS;
  const searched = useDeferredValue(query);
  const searching = searched.trim().length >= MIN_QUERY;
  const results = useMemo(
    () => (searching ? searchChats(withMessages, messages, searched) : []),
    [searching, withMessages, messages, searched],
  );

  /** Lleva el foco a la fila de una charla cuando la lista ya se volvió a dibujar. */
  const focusRow = (id: string, target: "a" | "[data-options]") =>
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-row="${id}"] ${target}`)?.focus(),
    );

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

  if (groups.length === 0) {
    return (
      <div className="y-empty">
        <b>Sin charlas</b>
        Empezá una y va a aparecer acá.
        <Link href="/chat" className="y-btn y-btn-ghost justify-self-start" onClick={onClose}>
          Empezar una charla
        </Link>
      </div>
    );
  }

  return (
    <div ref={listRef}>
      {withMessages.length >= SEARCH_FROM ? (
        <input
          type="search"
          className="y-input y-chat-search"
          aria-label="Buscar en tus charlas"
          placeholder="Buscar en tus charlas"
          autoComplete="off"
          enterKeyHint="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Con algo escrito, Escape lo borra; vacío, cierra la hoja.
            if (event.key === "Escape" && query !== "") {
              event.preventDefault();
              setQuery("");
            }
          }}
        />
      ) : null}
      <p className="sr-only" aria-live="polite">
        {searching
          ? results.length === 1
            ? "1 charla encontrada"
            : `${results.length} charlas encontradas`
          : ""}
      </p>
      {searching ? (
        results.length === 0 ? (
          <div className="y-empty">
            <b>No encontré «{searched.trim()}»</b>
            Busco en las charlas guardadas en este dispositivo.
            <button
              type="button"
              className="y-btn y-btn-ghost justify-self-start"
              onClick={() => {
                setQuery("");
                listRef.current?.querySelector("input")?.focus();
              }}
            >
              Borrar la búsqueda
            </button>
          </div>
        ) : (
          results.map(({ session, title, hits }) => (
            <section key={session.id} className="y-section" aria-label={title}>
              <h3 className="y-section-title truncate">{title}</h3>
              <div className="y-rows">
                {hits.length === 0 ? (
                  <Link href={`/chat/${session.id}`} className="y-row" onClick={onClose}>
                    <span className="y-row-title">Abrir la charla</span>
                  </Link>
                ) : (
                  hits.map((hit) => (
                    <Link
                      key={hit.messageId}
                      href={`/chat/${session.id}`}
                      className="y-row y-chat-hit"
                      onClick={() => {
                        jumpToMessage({ sessionId: session.id, messageId: hit.messageId });
                        onClose();
                      }}
                    >
                      <span className="y-row-sub">{hit.role === "user" ? "Vos" : "Ynara"}</span>
                      <span>
                        {hit.before}
                        <mark>{hit.match}</mark>
                        {hit.after}
                      </span>
                    </Link>
                  ))
                )}
              </div>
            </section>
          ))
        )
      ) : (
        groups.map((group) => (
          <section key={group.title} className="y-section" aria-label={group.title}>
            <h3 className="y-section-title">{group.title}</h3>
            <div className="y-rows">
              {group.items.map(({ session, when }) => {
                const title = conversationTitle(session, messages[session.id]) ?? "Charla";
                const optionsOpen = optionsId === session.id;
                const unfinished = unfinishedMark(messages[session.id]);
                const meta = [
                  ...(session.id === currentId ? ["Estás acá"] : []),
                  ...(unfinished ? [unfinished] : []),
                  ...(drafts.has(session.id) ? ["Borrador"] : []),
                  when,
                ].join(" · ");
                return (
                  <div key={session.id} className="y-chat-history-row" data-row={session.id}>
                    {renamingId === session.id ? (
                      <ConversationTitleField
                        value={title}
                        className="y-input"
                        onSave={(text) => renameSession(session.id, text)}
                        onExit={(how) => {
                          setRenamingId(null);
                          if (how === "key") focusRow(session.id, "a");
                        }}
                      />
                    ) : (
                      <>
                        <Link
                          href={`/chat/${session.id}`}
                          className="y-row"
                          aria-current={session.id === currentId ? "page" : undefined}
                          onClick={onClose}
                        >
                          <span className="y-row-title">{title}</span>
                          <span className="y-row-sub">{meta}</span>
                        </Link>
                        <button
                          type="button"
                          className="y-icon-btn"
                          aria-label={`Opciones de «${title}»`}
                          title="Opciones"
                          aria-expanded={optionsOpen}
                          data-options=""
                          onClick={() => setOptionsId(optionsOpen ? null : session.id)}
                        >
                          <KitIcon name="mas" size={18} />
                        </button>
                        <button
                          type="button"
                          className="y-icon-btn"
                          aria-label={`Borrar «${title}»`}
                          title="Borrar"
                          onClick={() => remove(session.id)}
                        >
                          <KitIcon name="borrar" size={18} />
                        </button>
                        {optionsOpen ? (
                          <div className="y-chat-history-opts">
                            <button
                              type="button"
                              className="y-btn y-btn-ghost y-btn-sm"
                              onClick={() => {
                                setOptionsId(null);
                                setRenamingId(session.id);
                              }}
                            >
                              Cambiar el nombre
                            </button>
                            {session.pinned || canPin ? (
                              <button
                                type="button"
                                className="y-btn y-btn-ghost y-btn-sm"
                                onClick={() => {
                                  setOptionsId(null);
                                  setSessionPinned(session.id, !session.pinned);
                                  // La fila cambia de grupo: el foco va a su «⋯» nuevo.
                                  focusRow(session.id, "[data-options]");
                                }}
                              >
                                {session.pinned ? "Dejar de fijar" : "Fijar arriba"}
                              </button>
                            ) : (
                              <p className="y-note">
                                Ya tenés {MAX_PINNED_SESSIONS} fijadas. Sacá una para fijar esta.
                              </p>
                            )}
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
      {!searching && withMessages.length >= NEAR_LIMIT ? (
        <p className="y-note y-chat-history-limit">
          Acá se guardan tus {MAX_PERSISTED_SESSIONS} charlas más recientes, con los últimos{" "}
          {MAX_PERSISTED_MESSAGES_PER_SESSION} mensajes de cada una. Las fijadas no se van.
        </p>
      ) : null}
    </div>
  );
}
