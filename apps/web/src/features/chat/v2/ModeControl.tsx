"use client";

import { displayMode } from "@ynara/core/features/chat";
import type { CSSProperties } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { ModePicker } from "@/components/frame/ModePicker";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useAutoModeEnabled } from "../autoMode";
import { useChatStore } from "../store";

/**
 * El modo, al principio del compositor (DESIGN.md §7.6: el modo se elige donde
 * se escribe). Sin charla, el selector fija con qué arranca la nueva. En una
 * charla, con «Automático» disponible se cambia ahí mismo (ADR-035); sin él, una
 * charla es un modo y el compositor solo lo dice, con el nombre entero. En
 * angosto, el selector es compacto (solo el diamante, el nombre en su etiqueta
 * accesible y en la hoja que abre) para no comerse el campo.
 */
export function ModeControl({ sessionId }: { sessionId?: string }) {
  const framed = useMediaQuery(BREAKPOINTS.framed);
  const autoEnabled = useAutoModeEnabled();
  const session = useChatStore((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const setSessionMode = useChatStore((s) => s.setSessionMode);

  if (!session || !sessionId) return <ModePicker compact={!framed} />;
  if (autoEnabled) {
    return (
      <ModePicker
        compact={!framed}
        value={session.requestMode ?? session.mode}
        onPick={(next) => setSessionMode(sessionId, next)}
      />
    );
  }
  const mode = displayMode(session);
  return (
    <span className="y-chat-mode">
      <span className="y-dot" style={{ "--c": `var(--m-${mode})` } as CSSProperties} />
      <span className="y-chat-mode-name">
        <span className="sr-only">Modo </span>
        {MODE_BY_ID[mode].label}
      </span>
    </span>
  );
}
