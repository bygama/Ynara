"use client";

import { useState } from "react";
import type { ModeId } from "@/components/ui/modes";
import { PromptChip } from "@/components/ui/PromptChip";
import { startersFor } from "../starters";

type Props = {
  mode: ModeId;
  /** Callback al tocar un arranque: manda ese texto. */
  onSend: (text: string) => void;
  /** Hay una toma de voz en curso: un arranque en el medio la haría perder. */
  disabled?: boolean;
};

/**
 * Chat vacío: una línea según el momento del día y dos arranques
 * (`starters.ts`) que mandan su texto al tocarlos. Apilados y alineados a la
 * izquierda, arriba, en el mismo marco y con el mismo relleno que el hilo: el
 * primer mensaje aparece donde estaba la línea, sin que nada salte. Nunca
 * scrollea. La hora se lee una vez al montar.
 */
export function EmptyConversation({ mode, onSend, disabled = false }: Props) {
  const [now] = useState(() => new Date());
  const { line, starters } = startersFor(mode, now);

  return (
    <div className="min-h-0 flex-1 px-4 pt-10">
      <div className="mx-auto flex w-full max-w-[var(--col-chat)] flex-col gap-6">
        <h2 className="text-title text-balance text-[var(--color-ink-deep)]">{line}</h2>
        <ul aria-label="Para arrancar" className="flex list-none flex-col items-start gap-2">
          {starters.map((starter) => (
            <li key={starter} className="max-w-full">
              <PromptChip
                label={starter}
                onClick={() => onSend(starter)}
                disabled={disabled}
                // Sin el crecer del hover (camino diario, quieto). 44 px de toque
                // en pantallas táctiles.
                className="min-h-11 max-w-full text-left hover:scale-100 [@media(pointer:fine)]:min-h-9"
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
