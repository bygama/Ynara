"use client";

import Link from "next/link";
import { type CSSProperties, useState } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { Waves } from "@/components/kit/Textures";
import type { ModeId } from "@/components/ui/modes";
import { useChatStore } from "../store";
import { recentConversations } from "./recents";
import { type ChatSuggestion, suggestionsFor } from "./suggestions";

type Props = {
  /** El modo en que se está: sus sugerencias van primero. */
  mode: ModeId;
  /** Tocar una sugerencia la manda, con su modo. */
  onSuggestion: (suggestion: ChatSuggestion) => void;
  /** La conversación abierta (vacía): no se ofrece seguirla. */
  excludeId?: string;
  /** Una toma de voz o una respuesta en curso: tocar una sugerencia ahora no manda. */
  disabled?: boolean;
};

/**
 * El inicio del Chat (demo `chat.js → paintEmpty`): el titular sobre el
 * territorio, las sugerencias por modo y «Seguir una conversación». Es también
 * el estado vacío de una cuenta nueva: sin charlas, solo el titular y las
 * sugerencias. Con la columna derecha (≥ 1320 px) las recientes van a la pila y
 * acá no se repiten.
 */
export function ChatStart({ mode, onSuggestion, excludeId, disabled = false }: Props) {
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const [now] = useState(() => Date.now());
  const suggestions = suggestionsFor(mode);
  // Sin charlas (una cuenta nueva) no hay «Seguir una conversación».
  const shown = recentConversations(sessions, messages, now)
    .filter((c) => c.id !== excludeId)
    .slice(0, 3);
  return (
    <div className="y-chat-start">
      <div className="y-chat-hero">
        <Waves />
        <h1 className="y-title">¿De qué hablamos?</h1>
      </div>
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
            Seguir una conversación
          </h2>
          <div className="y-rows">
            {shown.map((c) => (
              <Link key={c.id} href={`/chat/${c.id}`} className="y-row">
                <span className="y-row-main min-w-0 flex-1">
                  <span className="y-row-title block truncate">{c.title}</span>
                  <span className="y-row-sub block">{c.sub}</span>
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
