"use client";

import { Icon } from "@ynara/ui";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { LivingField } from "@/components/ui/LivingField";
import { ModeSheet } from "@/components/ui/ModeSheet";
import { AUTO_MODE_LABEL, MODE_BY_ID } from "@/components/ui/modes";
import { PromptChip } from "@/components/ui/PromptChip";
import { useNewChatMode } from "@/features/chat/autoMode";
import { startersFor } from "@/features/chat/starters";
import { useChatStore } from "@/features/chat/store";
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
 *
 * Sin conversaciones, en escritorio, el vacío ofrece los dos arranques del
 * momento (`starters.ts`): ahí no está el botón de nueva conversación (vive en
 * la barra lateral) y la pantalla quedaba en solo el título. Un arranque abre
 * la conversación y lo manda, como los arranques del chat vacío.
 */
export function ChatHome() {
  const startChat = useStartChat();
  const activeMode = useActiveMode();
  const [sheetOpen, setSheetOpen] = useState(false);
  const newChatMode = useNewChatMode();
  const auto = newChatMode === "auto";
  const mode = MODE_BY_ID[activeMode];
  const modeLabel = auto ? AUTO_MODE_LABEL : mode.label;
  const hasSessions = useChatStore((s) => Object.keys(s.sessions).length > 0);
  // La hora se lee una vez, al montar (como el chat vacío).
  const [now] = useState(() => new Date());

  const startNew = () => startChat(newChatMode);

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo de Hablar (constellation, DESIGN.md §2.2), teñido por el
          modo activo — paridad con la pantalla de conversación, que ya lo
          tenía. El landing era el único de la tab sin fondo (quedaba liso). */}
      <LivingField variant="constellation" modeId={activeMode} />

      <div className="mx-auto flex w-full max-w-[calc(var(--col-chat)+3rem)] flex-col gap-10 px-6 py-10">
        {/* `tabIndex={-1}`: recibe el foco si se borra la última conversación sin
            otro destino a la vista. `.text-title`, como el chat vacío: un título
            de pantalla, no un póster. */}
        <h1 tabIndex={-1} className="text-title text-[var(--color-ink-deep)] outline-none">
          ¿De qué hablamos?
        </h1>

        {hasSessions ? (
          <SessionsList />
        ) : (
          <ul
            aria-label="Para arrancar"
            className="hidden list-none flex-col items-start gap-2 lg:flex"
          >
            {startersFor(activeMode, now).starters.map((starter) => (
              <li key={starter} className="max-w-full">
                <PromptChip
                  label={starter}
                  onClick={() => startChat(newChatMode, starter, { send: true })}
                  // Quieto al pasar y 44 px de toque en pantallas táctiles, como en el chat vacío.
                  className="min-h-11 max-w-full text-left hover:scale-100 [@media(pointer:fine)]:min-h-9"
                />
              </li>
            ))}
          </ul>
        )}

        {/* En escritorio, empezar una conversación y elegir el modo viven en la
            barra lateral (único selector global): acá sobrarían. */}
        <div className="flex flex-col gap-2 lg:hidden">
          {/* Acción primaria: arranca en el modo activo, sin elegir nada. Azul de
            acento: el modo no tiñe botones (DESIGN.md §2.3). */}
          <Button onClick={startNew} fullWidth {...{ [NEW_CONVERSATION_ATTRIBUTE]: "" }}>
            <Icon name="dialogo" size={20} />
            Nueva conversación
          </Button>

          {/* Cambiar el modo con el que arranca (abre el picker global). 32 px a
              la vista y 44 de toque: el pseudo-elemento se mete 6 px arriba y abajo. */}
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-haspopup="dialog"
            aria-label={`Modo ${modeLabel}. Cambiar de modo`}
            className="relative inline-flex h-8 touch-manipulation items-center justify-center gap-2 self-center rounded-[var(--radius-pill)] px-4 text-body-sm before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-soft)]"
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
        </div>
      </div>

      <ModeSheet open={sheetOpen} onClose={() => setSheetOpen(false)} current={newChatMode} />
    </div>
  );
}
