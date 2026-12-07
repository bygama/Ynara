"use client";

import Link from "next/link";
import { useId } from "react";
import { sessionTitle } from "@/features/chat/sessionTitle";
import { useChatStore } from "@/features/chat/store";
import { cn } from "@/lib/cn";
import { SIDEBAR_ROW, SIDEBAR_ROW_ACTIVE, sidebarRailHidden } from "./styles";

/** Cuántas conversaciones entran en la barra. El resto vive en `/chat`. */
export const RECENTS_LIMIT = 6;

export type Recent = { id: string; title: string };

/**
 * Las últimas conversaciones, de la misma fuente que la lista de `/chat`
 * (`useChatStore`, ordenadas por `updatedAt`) y con el mismo título
 * (`sessionTitle`). Las que todavía no tienen mensajes no se listan, salvo la
 * que está abierta. En `/chat` no hay ninguna: la página ya las lista.
 */
export function useRecents(pathname: string): Recent[] {
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  if (pathname === "/chat") return [];

  return Object.values(sessions)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((s) => {
      const title = sessionTitle(messages[s.id]);
      if (title) return [{ id: s.id, title }];
      return pathname === `/chat/${s.id}` ? [{ id: s.id, title: "Nueva conversación" }] : [];
    })
    .slice(0, RECENTS_LIMIT);
}

/**
 * «Recientes» de la barra lateral. El título de la sección es solo para lectores
 * de pantalla: a la vista, la lista se explica sola. Sin color de modo. En el
 * riel no se ven (`sidebarRailHidden`) e `inert` las saca del foco y del árbol
 * accesible.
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
  const headingId = useId();
  if (recents.length === 0) return null;

  return (
    <section
      aria-labelledby={headingId}
      inert={rail}
      aria-hidden={rail || undefined}
      className={cn("flex flex-col", sidebarRailHidden)}
    >
      <h2 id={headingId} className="sr-only">
        Recientes
      </h2>
      <ul className="flex flex-col">
        {recents.map((r) => {
          const active = pathname === `/chat/${r.id}`;
          return (
            <li key={r.id}>
              <Link
                href={`/chat/${r.id}`}
                aria-current={active ? "page" : undefined}
                title={r.title}
                className={cn(
                  SIDEBAR_ROW,
                  "text-[var(--color-ink-soft)]",
                  active && SIDEBAR_ROW_ACTIVE,
                )}
              >
                <span className="truncate">{r.title}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
