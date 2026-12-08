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
 * Header de la conversación (mockup): volver + **presencia de Ynara** (orbe
 * teñido por el modo + "Ynara") y, a la derecha, el `ModeChip` que abre el
 * `ModeSheet` compartido. Elegir un modo fija el modo activo global; como una
 * sesión = un modo, si el modo elegido difiere del de esta conversación se
 * arranca una conversación nueva en él (la actual queda guardada).
 *
 * `thinking` hace latir el orbe más rápido mientras Ynara responde (presencia
 * como estado, no como adorno): el orbe refleja que está trabajando.
 *
 * Con «Automático» prendido (ADR-035) el chip dice el modo de los próximos
 * mensajes (`requestMode`) y abre la hoja de la conversación (`onOpenModes`),
 * que cambia el modo sin arrancar otra conversación.
 */
export function ChatHeader({
  mode,
  thinking = false,
  requestMode = mode,
  onOpenModes,
}: {
  mode: ModeId;
  thinking?: boolean;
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
      <div className="mx-auto flex w-full max-w-[var(--col-chat)] items-center gap-2">
        <button
          type="button"
          onClick={() => router.push("/hoy")}
          aria-label="Volver al inicio"
          className="flex h-11 w-11 items-center justify-center rounded-[var(--radius-pill)] text-[var(--color-ink-soft)] hover:bg-[var(--color-bg-soft)] hover:text-[var(--color-ink)]"
        >
          <Icon name="atras" size={20} />
        </button>
        <YnaraOrb size={34} modeId={mode} thinking={thinking} glow="halo" />
        <span
          className="text-body font-semibold text-[var(--color-ink)]"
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
