"use client";

import type { ChatRequestMode } from "@ynara/shared-schemas";
import { Icon } from "@ynara/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { AUTO_MODE_LABEL, MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { useChatStore } from "../store";

/**
 * El selector de modo de la conversación, en la fila de herramientas del campo
 * de escritura: el modo se elige donde se escribe (skill ynara-interfaz §10),
 * como el selector de modelo de un asistente, no en la cabecera.
 *
 * Abre el `ModeSheet` compartido. Elegir un modo fija el modo activo global;
 * como una sesión = un modo, si el elegido difiere del de esta conversación se
 * arranca una nueva en él (la actual queda guardada). Con «Automático»
 * prendido (ADR-035) dice el modo de los próximos mensajes (`requestMode`) y
 * abre la hoja de la conversación (`onOpenModes`), que cambia el modo sin
 * arrancar otra.
 *
 * 32 px a la vista (la fila de la caja) y 44 de toque: el pseudo-elemento se
 * mete 6 px arriba y abajo en el relleno.
 */
export function ChatModeButton({
  mode,
  requestMode = mode,
  onOpenModes,
}: {
  mode: ModeId;
  requestMode?: ChatRequestMode;
  onOpenModes?: (() => void) | undefined;
}) {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const auto = requestMode === "auto";
  const label = auto ? AUTO_MODE_LABEL : MODE_BY_ID[mode].label;

  const onAfterPick = (next: ChatRequestMode) => {
    if (next === mode || next === "auto") return;
    const id = createSession(next);
    router.push(`/chat/${id}`);
  };

  return (
    <>
      <button
        type="button"
        onClick={onOpenModes ?? (() => setSwitcherOpen(true))}
        aria-haspopup="dialog"
        aria-label={`Modo ${label}. Cambiar de modo`}
        className="relative inline-flex h-8 min-w-0 touch-manipulation items-center gap-2 rounded-[var(--radius-pill)] px-2 text-body-sm text-[var(--color-ink-soft)] transition-[color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:text-[var(--color-ink)] active:scale-[0.96] active:duration-[var(--duration-instant)]"
      >
        {/* El nodo del modo: lleno con su color; hueco en «Automático». */}
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-[var(--radius-pill)]",
            auto && "border border-[var(--color-ink)]",
          )}
          style={auto ? undefined : { backgroundColor: MODE_BY_ID[mode].markVar }}
        />
        <span className="truncate">{label}</span>
        <Icon name="chevron" size={14} />
      </button>
      {onOpenModes ? null : (
        <ModeSheet
          open={switcherOpen}
          onClose={() => setSwitcherOpen(false)}
          current={mode}
          onAfterPick={onAfterPick}
          note="Cambiar de modo arranca una conversación nueva. Esta queda guardada."
        />
      )}
    </>
  );
}
