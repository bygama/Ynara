"use client";

import type { ChatRequestMode } from "@ynara/shared-schemas";
import { Icon } from "@ynara/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ModeChip } from "@/components/ui/ModeChip";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { AUTO_MODE_LABEL, MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import { useChatStore } from "../store";

/**
 * Header de la conversación: la **presencia de Ynara** (orbe teñido por el
 * modo, y «Ynara» en el celular) y, a la derecha, el `ModeChip` que abre el
 * `ModeSheet` compartido. Sin flecha de volver: en escritorio la barra lateral
 * y en el celular la barra inferior (Chat, Hoy) ya llevan a donde volvería.
 * Elegir un modo fija el modo activo global; como una
 * sesión = un modo, si el modo elegido difiere del de esta conversación se
 * arranca una conversación nueva en él (la actual queda guardada).
 *
 * `busy` pausa el latido del orbe mientras Ynara responde: el turno tiene su
 * propia línea de estado con su diamante, y solo una cosa se mueve.
 *
 * Con «Automático» prendido (ADR-035) el chip dice el modo de los próximos
 * mensajes (`requestMode`) y abre la hoja de la conversación (`onOpenModes`),
 * que cambia el modo sin arrancar otra conversación.
 */
export function ChatHeader({
  mode,
  busy = false,
  requestMode = mode,
  onOpenModes,
}: {
  mode: ModeId;
  busy?: boolean;
  requestMode?: ChatRequestMode;
  onOpenModes?: () => void;
}) {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const auto = requestMode === "auto";

  const onAfterPick = (next: ChatRequestMode) => {
    if (next === mode || next === "auto") return;
    const id = createSession(next);
    router.push(`/chat/${id}`);
  };

  return (
    // Sin filete: la cabecera se separa del hilo con aire. A todo el ancho, con
    // el contenido en la columna del chat (`--col-chat`).
    <header className="shrink-0 px-4 py-2">
      <div className="mx-auto flex min-h-11 w-full max-w-[var(--col-chat)] items-center gap-2">
        <YnaraOrb size={34} modeId={mode} paused={busy} glow="halo" />
        {/* En escritorio el nombre ya está en la barra lateral. */}
        <span
          className="text-body font-semibold text-[var(--color-ink)] lg:hidden"
          style={{ fontFamily: "var(--font-display), 'Space Grotesk', system-ui, sans-serif" }}
        >
          Ynara
        </span>
        <button
          type="button"
          onClick={onOpenModes ?? (() => setSwitcherOpen(true))}
          aria-haspopup="dialog"
          aria-label={`Modo ${auto ? AUTO_MODE_LABEL : MODE_BY_ID[mode].label}. Cambiar de modo`}
          className="ml-auto inline-flex items-center gap-1 rounded-[var(--radius-pill)] py-1 pr-2 text-[var(--color-ink-soft)] hover:bg-[var(--color-bg-soft)]"
        >
          <ModeChip modeId={mode} auto={auto} />
          <Icon name="chevron" size={16} />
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
      </div>
    </header>
  );
}
