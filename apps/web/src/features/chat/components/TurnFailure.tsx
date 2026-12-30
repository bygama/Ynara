"use client";

import { CHAT_DAILY_LIMIT_CODE, chatDailyLimitCopy, chatErrorCopy } from "@ynara/shared-schemas";
import { PREMIUM_UPSELL, PremiumLimitLink } from "@/features/billing/PremiumLimitLink";
import { cn } from "@/lib/cn";
import { OTHER_TAB_CODE, OTHER_TURN_CODE } from "../constants";
import {
  clockTime,
  LONG_WAIT_SECONDS,
  retryWaitText,
  useRetryCountdown,
} from "../useRetryCountdown";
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
  /** El nombre del botón; por defecto «Reintentar». */
  retryLabel?: string;
};

/** Los 429 a los que `liveTurns` les pone el motivo. */
const BUSY_COPY: Record<string, string> = {
  [OTHER_TURN_CODE]: "Ynara está respondiendo en otra charla.",
  [OTHER_TAB_CODE]: "Ynara está respondiendo esta charla en otra pestaña.",
};

/**
 * Lo que dice la línea: el copy del código y, en una espera larga, a qué hora.
 * El anuncio del fallo (`MessageList`) dice lo mismo.
 */
export function failureText(
  errorCode: string | undefined,
  retryAt: number | undefined,
  long: boolean,
) {
  if (errorCode === CHAT_DAILY_LIMIT_CODE) {
    return chatDailyLimitCopy(retryAt === undefined ? null : clockTime(retryAt));
  }
  const copy = BUSY_COPY[errorCode ?? ""] ?? chatErrorCopy(errorCode);
  return long && retryAt !== undefined
    ? `${copy} Probá de nuevo a las ${clockTime(retryAt)}.`
    : copy;
}

/**
 * El final de un turno que falló, en el lugar de la respuesta: una línea en
 * tinta suave con lo que pasó y «Reintentar». No es una alerta: la persona no
 * hizo nada mal, y el turno termina como cualquier otro. El anuncio a lectores
 * lo hace la región viva de la lista, una vez.
 *
 * Con un 429 que dijo cuánto esperar, «Reintentar (12 s)» cuenta hacia atrás,
 * apagado, y se prende en cero. Las cifras son tabulares: el botón no baila
 * mientras cuenta. Una espera de más de 5 minutos (el tope diario, hasta la
 * medianoche) no cuenta: la línea dice a qué hora se puede seguir, en la zona
 * del dispositivo, y el botón aparece recién en los últimos 5 minutos.
 */
export function TurnFailure({
  errorCode,
  retryAt,
  onRetry,
  retryDisabled = false,
  retryLabel = "Reintentar",
}: Props) {
  const wait = useRetryCountdown(retryAt);
  const long = wait > LONG_WAIT_SECONDS;
  return (
    <div
      data-testid="turn-failure"
      className="-ml-2 flex min-h-11 min-w-0 flex-wrap items-center [@media(pointer:fine)]:min-h-8"
    >
      <p className="min-w-0 px-2 text-body-sm text-[var(--color-ink-soft)]">
        {failureText(errorCode, retryAt, long)}
      </p>
      {/* El tope de hoy con el plan gratuito: el camino a más uso, al lado. */}
      {PREMIUM_UPSELL && errorCode === CHAT_DAILY_LIMIT_CODE ? (
        <PremiumLimitLink
          className={cn(
            TEXT_ACTION,
            "text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
          )}
        />
      ) : null}
      {onRetry && !long ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={retryDisabled || wait > 0}
          className={cn(
            TEXT_ACTION,
            "tabular-nums text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
          )}
        >
          {wait > 0 ? `${retryLabel} (${retryWaitText(wait)})` : retryLabel}
        </button>
      ) : null}
    </div>
  );
}
