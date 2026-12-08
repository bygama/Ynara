"use client";

import { useRouter } from "next/navigation";
import { MODE_BY_ID } from "@/components/ui/modes";
import { sessionTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { relativeTime } from "@/lib/relativeTime";

/**
 * Conversaciones recientes (build-plan Fase D / chat plan W5): las sesiones del
 * chat store ordenadas por `updatedAt`, con el nodo del modo + el título (lo
 * primero que dijo la persona, `sessionTitle`) + tiempo relativo. Click →
 * retoma `/chat/[sessionId]`. Devuelve null
 * si no hay sesiones (la landing muestra solo "empezar una nueva"). Espeja el
 * `SessionsList` de mobile con primitives web.
 */
export function SessionsList() {
  const router = useRouter();
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);

  const ordered = Object.values(sessions).sort((a, b) => b.updatedAt - a.updatedAt);
  if (ordered.length === 0) return null;

  // Mismo título que en la barra lateral (`sessionTitle`): lo primero que dijo la persona.
  const title = (sessionId: string): string =>
    sessionTitle(messages[sessionId]) ?? "Conversación vacía";

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-caption text-[var(--color-ink-soft)]">Conversaciones recientes</h2>
      <ul className="flex flex-col gap-2">
        {ordered.map((session) => (
          <li key={session.id}>
            <button
              type="button"
              onClick={() => router.push(`/chat/${session.id}`)}
              className="lift flex w-full items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg)] p-4 text-left"
            >
              {/* Marca + título + un dato: el nodo lleva el color del modo. */}
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-[var(--radius-pill)]"
                style={{ backgroundColor: MODE_BY_ID[session.mode].markVar }}
              />
              <span
                title={title(session.id)}
                className="min-w-0 flex-1 truncate text-body text-[var(--color-ink)]"
              >
                {title(session.id)}
              </span>
              <span className="shrink-0 text-body-sm tabular-nums text-[var(--color-ink-soft)]">
                {relativeTime(session.updatedAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
