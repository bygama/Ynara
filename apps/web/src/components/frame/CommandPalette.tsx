"use client";

import { useEvents } from "@ynara/core/features/agenda";
import { SEARCH_MIN_LENGTH, useMemoryHits, useMemorySearch } from "@ynara/core/features/memory";
import { useTasks } from "@ynara/core/features/today";
import { useRouter } from "next/navigation";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { KitIcon, type KitIconName } from "@/components/kit/KitIcon";
import { MODES } from "@/components/ui/modes";
import { useAutoModeEnabled, useNewChatMode } from "@/features/chat/autoMode";
import { conversationTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { useStartChat } from "@/features/chat/useStartChat";
import { ABOUT_PATH, useAboutPending } from "@/features/onboarding/aboutLater";
import { useActiveModeStore } from "@/stores/mode";
import { resolveEffectiveTheme, useThemeStore } from "@/stores/theme";
import {
  eventsRangeForDay,
  localDayKey,
  PALETTE_EVENTS_AHEAD_DAYS,
  PALETTE_EVENTS_BACK_DAYS,
} from "./eventsRange";
import { eventHref, memoryHref, taskHref } from "./links";
import { FRAME_NAV, VOS } from "./nav";

/** Respiro entre tecla y búsqueda en la memoria: cada búsqueda cuesta un embedding. */
export const PALETTE_DEBOUNCE_MS = 300;
/** Cuántos resultados de cada fuente. */
const LIMIT = { memory: 4, events: 4, tasks: 3, chats: 3 } as const;

type Command = {
  id: string;
  group: string;
  label: string;
  icon: KitIconName;
  hint?: string;
  run: () => void;
};

type Props = {
  open: boolean;
  onClose: () => void;
  /** Búsqueda con la que abre (por ejemplo, desde `/buscar?q=`). */
  initialQuery?: string;
  /**
   * Cambia con cada pedido de apertura: un `openPalette(q)` con la paleta ya
   * abierta rearma la búsqueda con la nueva `initialQuery`.
   */
  requestKey?: number;
  /** Abre la voz (la acción «Hablar con Ynara»). */
  onVoice: () => void;
};

/** ¿`text` contiene `q`? Sin distinguir mayúsculas ni tildes. */
function matches(text: string | null | undefined, q: string): boolean {
  if (!text) return false;
  const fold = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  return fold(text).includes(fold(q));
}

/**
 * La paleta ⌘K (demo `palette.js`), en lugar de `/buscar` con el diseño nuevo:
 * ir a una sección, acciones (voz, charla nueva, tema, modo) y buscar en
 * los eventos, los pendientes y las charlas que ya están en el dispositivo, más
 * la memoria (`/v1/memory/search`, con debounce: cada búsqueda cuesta un
 * embedding). Al final, «Preguntarle a Ynara». Patrón combobox: el foco queda
 * en el campo y las flechas mueven la opción activa. No se anima (DESIGN.md §6.2).
 *
 * Los resultados llevan a su pantalla con los armadores de `links.ts`
 * (`/agenda?evento=`, `/hoy?pendiente=`, `/memoria?recuerdo=&capa=`): cada
 * pantalla decide si abre la hoja del ítem.
 */
export function CommandPalette({
  open,
  onClose,
  initialQuery = "",
  requestKey = 0,
  onVoice,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      inputRef.current?.focus();
    } else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape cierra vía onCancel; el clic en el fondo es un atajo de mouse.
    <dialog
      ref={dialogRef}
      aria-label="Buscar"
      className="y-dialog y-palette"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={(event) => {
        // El de algo que se abrió adentro no cierra la búsqueda.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      {open ? (
        <PaletteBody
          key={requestKey}
          inputRef={inputRef}
          initialQuery={initialQuery}
          onClose={onClose}
          onVoice={onVoice}
        />
      ) : null}
    </dialog>
  );
}

function PaletteBody({
  inputRef,
  initialQuery,
  onClose,
  onVoice,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  initialQuery: string;
  onClose: () => void;
  onVoice: () => void;
}) {
  const router = useRouter();
  const listId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [selected, setSelected] = useState(0);

  const startChat = useStartChat();
  const newChatMode = useNewChatMode();
  const autoEnabled = useAutoModeEnabled();
  const setMode = useActiveModeStore((s) => s.setMode);
  const setAuto = useActiveModeStore((s) => s.setAuto);
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  // Con rango: sin él el backend manda los 100 eventos más viejos. Estable (al día).
  const today = localDayKey(new Date());
  const eventsRange = useMemo(
    () => eventsRangeForDay(today, PALETTE_EVENTS_BACK_DAYS, PALETTE_EVENTS_AHEAD_DAYS),
    [today],
  );
  const events = useEvents(eventsRange);
  const tasks = useTasks();
  const aboutPending = useAboutPending();

  // Al abrir (y al rearmarse con otra búsqueda) el foco va al campo.
  useEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query), PALETTE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [query]);

  const q = query.trim();
  const searching = q.length >= SEARCH_MIN_LENGTH;
  // La memoria solo con la búsqueda asentada (el hook no corre por debajo del mínimo).
  const memory = useMemorySearch(searching ? debounced : "");
  // Lo que llega de la memoria vale solo para la búsqueda que está escrita: durante
  // el debounce (o mientras llega la nueva) no se muestran resultados viejos.
  const settled = searching && debounced.trim() === q && memory.data?.query === q;
  const memoryHits = settled ? (memory.data?.results ?? []).slice(0, LIMIT.memory) : [];
  // La búsqueda no dice si un momento es sensible: su texto se muestra recién al saberlo.
  const moments = useMemoryHits(memoryHits.filter((hit) => hit.layer === "episodic")).found;

  const go = useCallback((href: string) => () => router.push(href), [router]);
  const dark = resolveEffectiveTheme(theme) === "dark";

  const commands = useMemo<Command[]>(() => {
    const base: Command[] = [
      ...FRAME_NAV.map((item) => ({
        id: `go-${item.id}`,
        group: "Ir a",
        label: item.label,
        icon: item.icon,
        run: go(item.href),
      })),
      { id: "go-vos", group: "Ir a", label: VOS.label, icon: "persona", run: go(VOS.href) },
      { id: "voice", group: "Acciones", label: "Hablar con Ynara", icon: "mic", run: onVoice },
      {
        id: "new-chat",
        group: "Acciones",
        label: "Nueva charla",
        icon: "nuevo",
        run: () => startChat(newChatMode),
      },
      {
        id: "theme",
        group: "Acciones",
        label: dark ? "Pasar al tema Marfil" : "Pasar al tema Noche",
        icon: dark ? "sol" : "luna",
        run: () => setTheme(dark ? "light" : "dark"),
      },
      ...(aboutPending
        ? [
            {
              id: "about",
              group: "Acciones",
              label: "Contame de vos",
              icon: "persona" as const,
              hint: "Para conocerte mejor",
              run: go(ABOUT_PATH),
            },
          ]
        : []),
      ...(autoEnabled
        ? [
            {
              id: "mode-auto",
              group: "Modo",
              label: "Modo automático",
              icon: "adaptacion" as const,
              hint: "Ynara elige según lo que le pidas",
              run: setAuto,
            },
          ]
        : []),
      ...MODES.map((m) => ({
        id: `mode-${m.id}`,
        group: "Modo",
        label: `Modo ${m.label}`,
        icon: "adaptacion" as const,
        hint: m.blurb,
        run: () => setMode(m.id),
      })),
    ];
    const list = base.filter((c) => !q || matches(c.label, q));
    if (!searching) return list;

    const sensitive = new Map(
      moments.flatMap(({ item }) =>
        "is_sensitive" in item ? [[item.id, item.is_sensitive] as const] : [],
      ),
    );
    for (const hit of memoryHits) {
      const hidden = hit.layer === "episodic" && sensitive.get(hit.ref) !== false;
      list.push({
        id: `mem-${hit.layer}-${hit.ref}`,
        group: "Memoria",
        label: !hidden
          ? hit.snippet
          : sensitive.get(hit.ref)
            ? "Un momento · Sensible"
            : "Un momento",
        icon: "memoria",
        // Sin el texto, la fecha es lo que distingue a uno de otro.
        ...(hidden && hit.occurred_at
          ? {
              hint: new Date(hit.occurred_at).toLocaleDateString("es-AR", {
                day: "numeric",
                month: "long",
              }),
            }
          : null),
        run: go(memoryHref(hit.ref, hit.layer)),
      });
    }
    const evs = (events.data ?? [])
      .filter((e) => matches(e.title, q) || matches(e.location, q))
      .sort((a, b) => a.start_at.localeCompare(b.start_at))
      .slice(0, LIMIT.events);
    for (const e of evs) {
      list.push({
        id: `ev-${e.id}`,
        group: "Agenda",
        label: e.title,
        icon: "agenda",
        hint: new Date(e.start_at).toLocaleString("es-AR", {
          weekday: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
        run: go(eventHref(e.id)),
      });
    }
    for (const t of (tasks.data ?? []).filter((x) => matches(x.title, q)).slice(0, LIMIT.tasks)) {
      list.push({
        id: `task-${t.id}`,
        group: "Pendientes",
        label: t.title,
        icon: "check",
        hint: t.status === "done" ? "Hecho" : undefined,
        run: go(taskHref(t.id)),
      });
    }
    const chats = Object.values(sessions)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .flatMap((s) => {
        const title = conversationTitle(s, messages[s.id]);
        if (!title) return [];
        const hit = matches(title, q) || (messages[s.id] ?? []).some((m) => matches(m.text, q));
        return hit ? [{ id: s.id, title }] : [];
      })
      .slice(0, LIMIT.chats);
    for (const c of chats) {
      list.push({
        id: `chat-${c.id}`,
        group: "Charlas",
        label: c.title,
        icon: "dialogo",
        run: go(`/chat/${encodeURIComponent(c.id)}`),
      });
    }
    list.push({
      id: "ask",
      group: "Ynara",
      label: `Preguntarle a Ynara: «${q}»`,
      icon: "enviar",
      run: () => startChat(newChatMode, q, { send: true }),
    });
    return list;
  }, [
    go,
    q,
    searching,
    memoryHits,
    moments,
    events.data,
    tasks.data,
    sessions,
    messages,
    dark,
    aboutPending,
    autoEnabled,
    newChatMode,
    onVoice,
    setAuto,
    setMode,
    setTheme,
    startChat,
  ]);

  const active = Math.min(selected, Math.max(commands.length - 1, 0));
  const optionId = (i: number) => `${listId}-${i}`;

  const run = (i: number) => {
    const command = commands[i];
    if (!command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (commands.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected((active + 1) % commands.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((active - 1 + commands.length) % commands.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(active);
    }
  };

  // La opción activa siempre a la vista.
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
  });

  const memoryBusy = searching && !memory.isError && !settled;
  const empty = commands.length === 0;
  const status = empty
    ? "Sin resultados."
    : !searching
      ? ""
      : memory.isError
        ? "No pude buscar en tu memoria. Lo demás sí está."
        : memoryBusy
          ? "Buscando en tu memoria…"
          : `${commands.length} ${commands.length === 1 ? "resultado" : "resultados"}`;

  // Los comandos por grupo, en orden, con su índice global (para la opción activa).
  const groups: { name: string; items: { command: Command; index: number }[] }[] = [];
  commands.forEach((command, index) => {
    const last = groups.at(-1);
    if (last && last.name === command.group) last.items.push({ command, index });
    else groups.push({ name: command.group, items: [{ command, index }] });
  });
  return (
    <div className="y-palette-in">
      <div className="y-palette-input">
        <KitIcon name="buscar" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Buscar o pedirle algo a Ynara…"
          aria-label="Buscar, ir a una sección o pedirle algo a Ynara"
          autoComplete="off"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={commands.length ? optionId(active) : undefined}
        />
        <kbd className="y-kbd">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Resultados" className="y-palette-list">
        {groups.map((group, gi) => (
          // biome-ignore lint/a11y/useSemanticElements: un grupo de opciones del listbox (patrón ARIA), no un fieldset.
          <div key={group.name} role="group" aria-labelledby={`${listId}-g${gi}`}>
            <div id={`${listId}-g${gi}`} role="presentation" className="y-palette-group">
              {group.name}
            </div>
            {group.items.map(({ command: c, index: i }) => (
              <div
                key={c.id}
                id={optionId(i)}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                className="y-cmd"
                onClick={() => run(i)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") run(i);
                }}
                onMouseEnter={() => setSelected(i)}
              >
                <KitIcon name={c.icon} size={16} />
                <span>{c.label}</span>
                {c.hint ? <small>{c.hint}</small> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      {empty ? (
        <p className="y-palette-status" aria-hidden>
          Sin resultados para «{q}».
        </p>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {status}
      </p>
      {memoryBusy ? (
        <p className="y-palette-status" aria-hidden>
          Buscando en tu memoria…
        </p>
      ) : null}
    </div>
  );
}
