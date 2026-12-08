"use client";

import { Icon } from "@ynara/ui";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { LivingField } from "@/components/ui/LivingField";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { AUTO_MODE_LABEL, MODE_BY_ID } from "@/components/ui/modes";
import { useNewChatMode } from "@/features/chat/autoMode";
import { NEW_CONVERSATION_ATTRIBUTE } from "@/features/chat/useConversationActions";
import { useStartChat } from "@/features/chat/useStartChat";
import { useActiveMode } from "@/hooks/useActiveMode";
import { cn } from "@/lib/cn";
import { SessionsList } from "./SessionsList";

/**
 * Landing de la tab **Chat**: conversaciones recientes (retomar) + arranque de
 * una nueva. La nueva conversación arranca en el **modo activo** de un toque —
 * sin muro de "elegí un modo" (esa fricción se sacó). El modo se cambia con el
 * chip, que abre el `ModeSheet` compartido (fija el modo global). Una sesión =
 * un modo, así que la sesión nace en el modo activo del momento. Con
 * «Automático» (ADR-035) arranca en él, salvo que la persona haya elegido un modo.
 */
export function ChatHome() {
  const startChat = useStartChat();
  const activeMode = useActiveMode();
  const [sheetOpen, setSheetOpen] = useState(false);
  const newChatMode = useNewChatMode();
  const auto = newChatMode === "auto";
  const mode = MODE_BY_ID[activeMode];
  const modeLabel = auto ? AUTO_MODE_LABEL : mode.label;

  const startNew = () => startChat(newChatMode);

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo de Hablar (constellation, DESIGN.md §2.2), teñido por el
          modo activo — paridad con la pantalla de conversación, que ya lo
          tenía. El landing era el único de la tab sin fondo (quedaba liso). */}
      <LivingField variant="constellation" modeId={activeMode} />

      <div className="mx-auto flex w-full max-w-[calc(var(--col-chat)+3rem)] flex-col gap-8 px-6 py-8">
        <header className="flex flex-col gap-2">
          {/* `tabIndex={-1}`: recibe el foco si se borra la última conversación sin otro destino a la vista. */}
          <h1 tabIndex={-1} className="text-display text-[var(--color-ink-deep)] outline-none">
            ¿De qué hablamos?
          </h1>
          <p className="text-body text-[var(--color-ink-soft)]">
            Retomá una conversación o empezá una nueva.
          </p>
        </header>

        <SessionsList />

        {/* En escritorio, empezar una conversación y elegir el modo viven en la
            barra lateral (único selector global): acá sobrarían. */}
        <section className="flex flex-col gap-3 lg:hidden">
          <h2 className="text-caption text-[var(--color-ink-soft)]">Empezar una nueva</h2>

          {/* Acción primaria: arranca en el modo activo, sin elegir nada. Azul de
            acento: el modo no tiñe botones (DESIGN.md §2.3). */}
          <Button onClick={startNew} fullWidth {...{ [NEW_CONVERSATION_ATTRIBUTE]: "" }}>
            <Icon name="dialogo" size={20} />
            Nueva conversación
          </Button>

          {/* Cambiar el modo con el que arranca (abre el picker global). */}
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-haspopup="dialog"
            aria-label={`Modo ${modeLabel}. Cambiar de modo`}
            className="inline-flex items-center justify-center gap-2 self-center rounded-[var(--radius-pill)] px-3 py-1.5 text-body-sm transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-soft)]"
          >
            <span
              aria-hidden
              className={cn(
                "h-2 w-2 shrink-0 rounded-[var(--radius-pill)]",
                auto && "border border-[var(--color-ink)]",
              )}
              style={auto ? undefined : { backgroundColor: mode.markVar }}
            />
            <span className="text-[var(--color-ink-soft)]">
              Modo · <span className="font-semibold text-[var(--color-ink)]">{modeLabel}</span> ·
              cambiar
            </span>
          </button>
        </section>
      </div>

      <ModeSheet open={sheetOpen} onClose={() => setSheetOpen(false)} current={newChatMode} />
    </div>
  );
}
