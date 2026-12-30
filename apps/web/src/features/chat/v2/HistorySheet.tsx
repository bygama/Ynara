"use client";

import {
  MAX_PERSISTED_MESSAGES_PER_SESSION,
  MAX_PERSISTED_SESSIONS,
  MAX_PINNED_SESSIONS,
} from "@ynara/core/features/chat";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatedList } from "@/components/kit/AnimatedList";
import { Button, ButtonLink } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { Input } from "@/components/kit/Field";
import { KitIcon } from "@/components/kit/KitIcon";
import { ActionMenu, Menu, type MenuEntry } from "@/components/kit/Menu";
import { Row, RowList } from "@/components/kit/Row";
import { EmptyState } from "@/components/kit/States";
import { useToast } from "@/components/kit/ToastStack";
import { Tooltip } from "@/components/kit/Tooltip";
import { ConversationTitleField } from "../components/ConversationTitleField";
import { groupConversations } from "../conversationGroups";
import { draftIds, noDraftIds, subscribeToDrafts } from "../drafts";
import { jumpToMessage } from "../messageJump";
import { MIN_QUERY, searchChats } from "../searchChats";
import { conversationTitle } from "../sessionTitle";
import { useChatStore } from "../store";
import { deleteWithUndo } from "./deleteWithUndo";
import { unfinishedMark } from "./recents";
import { ShareSheet } from "./ShareSheet";

/** Lo que dice el aviso al borrar una charla. */
export const DELETED_TOAST = "Charla borrada. Lo que Ynara guardó de ella queda en Memoria.";

/** Desde cuántas charlas guardadas se avisa que las más viejas se van a ir. */
const NEAR_LIMIT = MAX_PERSISTED_SESSIONS - 5;

/** Con cuántas charlas ya conviene buscar. */
const SEARCH_FROM = 2;

/** Cuánto se espera a que se vaya la hoja del menú (en el celular) antes de actuar igual. */
const MENU_GONE_MS = 1000;

/** Un renglón del historial: el título de un grupo o una charla. */
type Entry =
  | { key: string; heading: string }
  | { key: string; heading?: undefined; title: string; meta: string; pinned: boolean };

type Props = {
  open: boolean;
  onClose: () => void;
  /** La conversación abierta: borrarla lleva al inicio del chat. */
  currentId?: string;
};

/**
 * El historial de charlas (demo `chat.js → historySheet`), agrupado por cuándo se tocó
 * cada una, con las fijadas arriba. Se busca por el título y por lo que se dijo: tocar un
 * resultado abre la charla en ese mensaje. «⋯», el clic derecho o apretar largo abren las
 * opciones de una fila (cambiarle el nombre, fijarla, compartirla, borrarla). Borrar es al toque y el aviso ofrece deshacer; el foco pasa a la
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
  const [sharing, setSharing] = useState<{ id: string; open: boolean } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const withMessages = useMemo(
    () => Object.values(sessions).filter((s) => (messages[s.id]?.length ?? 0) > 0),
    [sessions, messages],
  );
  // Lo que dice cada fila se arma acá y no al dibujarla: una borrada se sigue viendo mientras
  // se va, y sus mensajes ya no están.
  const entries = useMemo(
    () =>
      groupConversations(withMessages, now).flatMap((group): Entry[] => [
        { key: `grupo ${group.title}`, heading: group.title },
        ...group.items.map(({ session, when }) => ({
          key: session.id,
          title: conversationTitle(session, messages[session.id]) ?? "Charla",
          meta: [
            session.id === currentId ? "Estás acá" : null,
            unfinishedMark(messages[session.id]),
            drafts.has(session.id) ? "Borrador" : null,
            when,
          ]
            .filter(Boolean)
            .join(" · "),
          pinned: Boolean(session.pinned),
        })),
      ]),
    [withMessages, messages, drafts, currentId, now],
  );
  const canPin = withMessages.filter((s) => s.pinned).length < MAX_PINNED_SESSIONS;
  const searched = useDeferredValue(query);
  const searching = searched.trim().length >= MIN_QUERY;
  const results = useMemo(
    () => (searching ? searchChats(withMessages, messages, searched) : []),
    [searching, withMessages, messages, searched],
  );

  /** Lleva el foco a la fila de una charla cuando la lista ya se volvió a dibujar. */
  const focusRow = (id: string) =>
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-row="${id}"] a`)?.focus(),
    );

  /** Fijar cambia la fila de lugar, y al moverla el navegador le saca el foco. */
  const pin = (id: string, pinned: boolean) => {
    setSessionPinned(id, pinned);
    requestAnimationFrame(() =>
      listRef.current
        ?.querySelector<HTMLElement>(`[data-row="${id}"] [aria-haspopup="menu"]`)
        ?.focus(),
    );
  };

  /**
   * En el celular el menú es otra hoja y tarda en irse: hasta entonces el foco no puede
   * salir de ella, y un aviso se dibujaría adentro y se iría con la fila.
   */
  const afterMenu = (run: () => void) => {
    const until = performance.now() + MENU_GONE_MS;
    const check = () => {
      const menu = listRef.current?.querySelector("dialog[open]");
      if (menu && performance.now() < until) requestAnimationFrame(check);
      else run();
    };
    check();
  };

  const remove = (id: string) => {
    // Las que se están yendo no cuentan.
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("li:not([inert]) [data-row]") ?? [],
    );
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

  const optionsOf = (id: string, pinned: boolean): MenuEntry[] => {
    const full = !pinned && !canPin;
    return [
      { label: "Cambiar el nombre", onSelect: () => afterMenu(() => setRenamingId(id)) },
      {
        label: pinned ? "Dejar de fijar" : "Fijar arriba",
        disabled: full,
        hint: full
          ? `Ya tenés ${MAX_PINNED_SESSIONS} fijadas. Sacá una para fijar esta.`
          : undefined,
        onSelect: () => afterMenu(() => pin(id, !pinned)),
      },
      { label: "Compartir", onSelect: () => afterMenu(() => setSharing({ id, open: true })) },
      "separator",
      { label: "Borrar", danger: true, onSelect: () => afterMenu(() => remove(id)) },
    ];
  };

  if (entries.length === 0) {
    return (
      <EmptyState
        title="Sin charlas"
        action={
          <ButtonLink href="/chat" onClick={onClose}>
            Empezar una charla
          </ButtonLink>
        }
      >
        Empezá una y va a aparecer acá.
      </EmptyState>
    );
  }

  return (
    <div ref={listRef}>
      {withMessages.length >= SEARCH_FROM ? (
        <Input
          type="search"
          className="y-chat-search"
          label={<span className="sr-only">Buscar en tus charlas</span>}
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
          <EmptyState
            title={<>No encontré «{searched.trim()}»</>}
            action={
              <Button
                onClick={() => {
                  setQuery("");
                  listRef.current?.querySelector("input")?.focus();
                }}
              >
                Borrar la búsqueda
              </Button>
            }
          >
            Busco en las charlas guardadas en este dispositivo.
          </EmptyState>
        ) : (
          results.map(({ session, title, hits }) => (
            <section key={session.id} className="y-section" aria-label={title}>
              <h3 className="y-section-title truncate">{title}</h3>
              <RowList>
                {hits.length === 0 ? (
                  <Row href={`/chat/${session.id}`} title="Abrir la charla" onClick={onClose} />
                ) : (
                  hits.map((hit) => (
                    <Row
                      key={hit.messageId}
                      href={`/chat/${session.id}`}
                      className="y-chat-hit"
                      wrap
                      onClick={() => {
                        jumpToMessage({ sessionId: session.id, messageId: hit.messageId });
                        onClose();
                      }}
                      sub={hit.role === "user" ? "Vos" : "Ynara"}
                      title={
                        <>
                          {hit.before}
                          <mark>{hit.match}</mark>
                          {hit.after}
                        </>
                      }
                    />
                  ))
                )}
              </RowList>
            </section>
          ))
        )
      ) : (
        <AnimatedList items={entries} itemKey={(entry) => entry.key} label="Tus charlas">
          {(entry) => {
            if (entry.heading !== undefined) {
              return <h3 className="y-section-title">{entry.heading}</h3>;
            }
            const { key: id, title, meta, pinned } = entry;
            const options = { label: `Opciones de «${title}»`, items: optionsOf(id, pinned) };
            const deleteLabel = `Borrar «${title}»`;
            return (
              <div className="y-row-line y-chat-history-row" data-row={id}>
                {renamingId === id ? (
                  <ConversationTitleField
                    value={title}
                    className="y-input"
                    onSave={(text) => renameSession(id, text)}
                    onExit={(how) => {
                      setRenamingId(null);
                      if (how === "key") focusRow(id);
                    }}
                  />
                ) : (
                  <>
                    <ActionMenu {...options} className="min-w-0 flex-1">
                      <Row
                        href={`/chat/${id}`}
                        title={title}
                        sub={meta}
                        current={id === currentId}
                        onClick={onClose}
                      />
                    </ActionMenu>
                    <Menu
                      {...options}
                      align="end"
                      trigger={(props) => (
                        <Tooltip text={options.label}>
                          <button
                            {...props}
                            type="button"
                            className="y-icon-btn"
                            aria-label={options.label}
                          >
                            <KitIcon name="mas" size={18} />
                          </button>
                        </Tooltip>
                      )}
                    />
                    <Tooltip text={deleteLabel}>
                      <button
                        type="button"
                        className="y-icon-btn"
                        aria-label={deleteLabel}
                        onClick={() => remove(id)}
                      >
                        <KitIcon name="borrar" size={18} />
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            );
          }}
        </AnimatedList>
      )}
      {!searching && withMessages.length >= NEAR_LIMIT ? (
        <p className="y-note y-chat-history-limit">
          Acá se guardan tus {MAX_PERSISTED_SESSIONS} charlas más recientes, con los últimos{" "}
          {MAX_PERSISTED_MESSAGES_PER_SESSION} mensajes de cada una. Las fijadas no se van.
        </p>
      ) : null}
      {sharing ? (
        <ShareSheet
          key={sharing.id}
          open={sharing.open}
          onClose={() => setSharing({ ...sharing, open: false })}
          sessionId={sharing.id}
        />
      ) : null}
    </div>
  );
}
