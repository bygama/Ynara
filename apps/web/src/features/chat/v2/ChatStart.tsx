"use client";

import Link from "next/link";
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import type { ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { useUserStore } from "@/stores/user";
import { draftIds, noDraftIds, subscribeToDrafts } from "../drafts";
import { useChatStore } from "../store";
import { greetingText } from "./greeting";
import { recentConversations } from "./recents";
import { type ChatSuggestion, suggestionsFor } from "./suggestions";
import type { FirstChat } from "./useFirstChat";

const GREETED_KEY = "ynara.chat.greeted";

/** Si este dispositivo ya mostró el saludo alguna vez. */
function greetedBefore(): boolean {
  try {
    return window.localStorage.getItem(GREETED_KEY) !== null;
  } catch {
    return true;
  }
}

type Props = {
  /** El modo en que se está: sus sugerencias van primero. */
  mode: ModeId;
  /** Tocar una sugerencia: la manda, con su modo, o completa el campo si `writes`. */
  onSuggestion: (suggestion: ChatSuggestion) => void;
  /** La conversación abierta (vacía): no se ofrece seguirla. */
  excludeId?: string;
  /** Una toma de voz o una respuesta en curso: tocar una sugerencia ahora no manda. */
  disabled?: boolean;
  /**
   * La primera vez (`useFirstChat`), Ynara saluda en lugar de «¿De qué hablamos?».
   * Mientras no se sabe, el inicio espera vacío: ni el titular ni el orden de las
   * sugerencias cambian a la vista.
   */
  firstChat?: FirstChat;
};

/**
 * El inicio del Chat (demo `chat.js → paintEmpty`): el titular sobre el
 * territorio, las sugerencias por modo y «Seguir una charla». Es también
 * el estado vacío de una cuenta nueva: sin charlas, solo el titular y las
 * sugerencias. Con la columna derecha (≥ 1320 px) las recientes van a la pila y
 * acá no se repiten. La primera vez que se abre el Chat, el titular es el saludo
 * de Ynara (`greeting.ts`): su nombre, lo que eligió en la bienvenida y por dónde
 * arrancar; las sugerencias de esos modos van primero.
 */
export function ChatStart({
  mode,
  onSuggestion,
  excludeId,
  disabled = false,
  firstChat = "returning",
}: Props) {
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const drafts = useSyncExternalStore(subscribeToDrafts, draftIds, noDraftIds);
  const name = useUserStore((s) => s.displayName).trim();
  const interested = useUserStore((s) => s.interestedModes);
  const [now] = useState(() => Date.now());
  const greets = firstChat === "first";
  // La primera vez, lo que eligió en la bienvenida va primero: por ahí propone arrancar.
  const suggestions = suggestionsFor(greets && interested.length ? interested : mode);
  // Sin charlas (una cuenta nueva) no hay «Seguir una charla».
  const shown = recentConversations(sessions, messages, now)
    .filter((c) => c.id !== excludeId)
    .slice(0, 3);
  // La entrada del saludo es un momento raro: una sola vez por dispositivo.
  const [greeted] = useState(greetedBefore);
  useEffect(() => {
    if (!greets) return;
    try {
      window.localStorage.setItem(GREETED_KEY, "1");
    } catch {
      // Sin storage, el saludo vuelve a entrar con su animación: no rompe nada.
    }
  }, [greets]);
  const rise = greets && !greeted;
  return (
    // Mientras no se sabe si es la primera vez, el inicio de siempre ocupa su lugar sin
    // verse (nada salta al llegar la respuesta) y fuera del árbol accesible.
    <div
      className="y-chat-start"
      style={firstChat === "unknown" ? { visibility: "hidden" } : undefined}
      aria-busy={firstChat === "unknown" || undefined}
    >
      {greets ? (
        // Ynara habla primero: el titular es su saludo y la bajada, por dónde arrancar.
        <div className={cn("y-chat-hero y-chat-greet", rise && "y-rise")}>
          <h1 className="y-title">
            Hola
            {name ? (
              <>
                , <em>{name}</em>
              </>
            ) : null}
            .
          </h1>
          <p className="y-chat-greet-text">{greetingText(interested)}</p>
        </div>
      ) : (
        <div className="y-chat-hero">
          <h1 className="y-title">¿De qué hablamos?</h1>
        </div>
      )}
      <ul className="y-chat-prompts" aria-label="Sugerencias para arrancar">
        {suggestions.map((s) => (
          <li key={s.text}>
            <button
              type="button"
              className="y-chat-prompt"
              disabled={disabled}
              onClick={() => onSuggestion(s)}
            >
              <small>
                <span className="y-dot" style={{ "--c": `var(--m-${s.mode})` } as CSSProperties} />
                {s.label}
              </small>
              <span className="y-chat-prompt-text">{s.text}</span>
              <span className="y-chat-arrow" aria-hidden>
                <KitIcon name="flecha" size={16} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length > 0 ? (
        <section className="y-section y-chat-recents" aria-labelledby="y-chat-recents-title">
          <h2 id="y-chat-recents-title" className="y-section-title">
            Seguir una charla
          </h2>
          <div className="y-rows">
            {shown.map((c) => (
              <Link key={c.id} href={`/chat/${c.id}`} className="y-row">
                <span className="y-row-main min-w-0 flex-1">
                  <span className="y-row-title block truncate">{c.title}</span>
                  <span className="y-row-sub block">
                    {drafts.has(c.id) ? `Borrador · ${c.sub}` : c.sub}
                  </span>
                </span>
                <span className="y-chat-row-arrow" aria-hidden>
                  <KitIcon name="flecha" size={16} />
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
