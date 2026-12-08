"use client";

import { cn } from "@/lib/cn";
import { COPY_LABEL, useCopy } from "../useCopy";
import { QUIET_UNTIL_TURN, SHOWN_ON_TOUCH, TEXT_ACTION } from "./textAction";

type Props = {
  /** Texto de la respuesta (lo que se copia). */
  text: string;
  /** El turno sigue llegando: la fila guarda su lugar pero no se ve. */
  streaming: boolean;
  /** La persona cortó la respuesta: se dice en la fila. */
  canceled: boolean;
  /** El modelo cortó la respuesta por largo: se dice y se ofrece «Seguir». */
  cut?: boolean;
  /** Es la última respuesta: sus botones se ven siempre; los de las viejas, al pasar o enfocar. */
  latest: boolean;
  /**
   * Vuelve a preguntar lo mismo y reemplaza esta respuesta. Solo lo recibe la
   * última, cerrada entera; sin esto no hay «Repetir».
   */
  onRegenerate?: (() => void) | undefined;
  /** Pide que siga desde donde cortó. Solo lo recibe la última, si cortó por largo. */
  onContinue?: (() => void) | undefined;
  /** Hay otro envío o una toma de voz en curso: repetir o seguir ahora la pisaría. */
  actionsDisabled?: boolean;
};

/**
 * El pie de una respuesta: una fila callada, siempre de una línea (entra a
 * 320 px). «Copiar» en todas; en la última, «Repetir» (la misma pregunta otra
 * vez, en el mismo modo) o, si el modelo la cortó por largo, «Respuesta
 * cortada» con «Seguir». Leer en voz alta llega
 * cuando la voz pueda leer cualquier respuesta, no solo la del turno hablado.
 * Mientras el turno llega, la fila ya ocupa su alto, invisible e inerte: al
 * cerrar el stream no empuja nada. En las respuestas viejas los botones no se
 * dibujan en reposo y aparecen al pasar o enfocar el turno; sin hover, siempre.
 */
export function AnswerFooter({
  text,
  streaming,
  canceled,
  cut = false,
  latest,
  onRegenerate,
  onContinue,
  actionsDisabled = false,
}: Props) {
  const { copy, onCopy } = useCopy(text);

  return (
    <div
      aria-hidden={streaming || undefined}
      inert={streaming || undefined}
      className={cn(
        "-ml-2 mt-1 flex min-h-11 min-w-0 items-center [@media(pointer:fine)]:min-h-8",
        streaming && "invisible",
      )}
    >
      <span className={cn("inline-flex", !latest && cn(QUIET_UNTIL_TURN, SHOWN_ON_TOUCH))}>
        <button
          type="button"
          onClick={onCopy}
          aria-label={copy === "idle" ? "Copiar la respuesta" : COPY_LABEL[copy]}
          className={cn(TEXT_ACTION, copy === "failed" && "text-[var(--color-error)]")}
        >
          {COPY_LABEL[copy]}
        </button>
      </span>
      {onRegenerate ? (
        <button
          type="button"
          onClick={onRegenerate}
          disabled={actionsDisabled}
          className={TEXT_ACTION}
        >
          Repetir
        </button>
      ) : null}
      {canceled ? (
        <p className="ml-2 min-w-0 truncate text-body-sm text-[var(--color-ink-soft)]">
          Respuesta cancelada
        </p>
      ) : null}
      {cut ? (
        <>
          <p className="ml-2 min-w-0 truncate text-body-sm text-[var(--color-ink-soft)]">
            Respuesta cortada
          </p>
          {onContinue ? (
            <button
              type="button"
              onClick={onContinue}
              disabled={actionsDisabled}
              className={cn(
                TEXT_ACTION,
                "shrink-0 text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
              )}
            >
              Seguir
            </button>
          ) : null}
        </>
      ) : null}
      {/* El nuevo nombre del botón no se anuncia solo: lo dice esta región
          (sin `role="status"`: el único status del hilo es el anuncio de la
          respuesta en MessageList). */}
      <span aria-live="polite" className="sr-only">
        {copy === "idle" ? "" : COPY_LABEL[copy]}
      </span>
    </div>
  );
}
