"use client";

import { chatErrorCopy } from "@ynara/shared-schemas";
import { cn } from "@/lib/cn";
import { retryWaitText, useRetryCountdown } from "../useRetryCountdown";
import { TEXT_ACTION } from "./textAction";

type Props = {
  /** El código del fallo (`chatErrorCopy`). */
  errorCode?: string | undefined;
  /** Hasta cuándo espera el reintento (429 con `Retry-After`). */
  retryAt?: number | undefined;
  /** Mandar la pregunta otra vez. Sin esto, la línea no ofrece reintentar. */
  onRetry?: (() => void) | undefined;
  /** Hay una toma de voz en curso: reintentar ahora la haría perder. */
  retryDisabled?: boolean;
};

/**
 * El final de un turno que falló, en el lugar de la respuesta: una línea en
 * tinta suave con lo que pasó y «Reintentar». No es una alerta: la persona no
 * hizo nada mal, y el turno termina como cualquier otro. El anuncio a lectores
 * lo hace la región viva de la lista, una vez.
 *
 * Con un 429 que dijo cuánto esperar, «Reintentar (12 s)» cuenta hacia atrás,
 * apagado, y se prende en cero. Las cifras son tabulares: el botón no baila
 * mientras cuenta.
 */
export function TurnFailure({ errorCode, retryAt, onRetry, retryDisabled = false }: Props) {
  const wait = useRetryCountdown(retryAt);
  return (
    <div
      data-testid="turn-failure"
      className="-ml-2 flex min-h-11 min-w-0 flex-wrap items-center [@media(pointer:fine)]:min-h-8"
    >
      <p className="min-w-0 px-2 text-body-sm text-[var(--color-ink-soft)]">
        {chatErrorCopy(errorCode)}
      </p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={retryDisabled || wait > 0}
          className={cn(
            TEXT_ACTION,
            "tabular-nums text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
          )}
        >
          {wait > 0 ? `Reintentar (${retryWaitText(wait)})` : "Reintentar"}
        </button>
      ) : null}
    </div>
  );
}
