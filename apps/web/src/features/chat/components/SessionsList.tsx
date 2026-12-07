"use client";

import { useRouter } from "next/navigation";
import { ModeChip } from "@/components/ui/ModeChip";
import { sessionTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { relativeTime } from "@/lib/relativeTime";

/**
 * Conversaciones recientes (build-plan Fase D / chat plan W5): las sesiones del
 * chat store ordenadas por `updatedAt`, con `ModeChip` + el título (lo primero
 * que dijo la persona, `sessionTitle`) + tiempo relativo. Click → retoma `/chat/[sessionId]`. Devuelve null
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
              className="flex w-full flex-col gap-1.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg)] p-4 text-left transition-colors hover:bg-[var(--color-bg-soft)]"
            >
              <span className="flex items-center justify-between gap-2">
                <ModeChip modeId={session.mode} />
                <span className="text-caption text-[var(--color-ink-soft)]">
                  {relativeTime(session.updatedAt)}
                </span>
              </span>
              <span
                title={title(session.id)}
                className="truncate text-body-sm text-[var(--color-ink-soft)]"
              >
                {title(session.id)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
