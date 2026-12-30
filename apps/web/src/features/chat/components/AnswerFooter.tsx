"use client";

import { useMemo } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { Menu } from "@/components/kit/Menu";
import { Tooltip } from "@/components/kit/Tooltip";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { speakableText } from "@/lib/voice";
import { plainText } from "../plainText";
import { REPEAT_VARIANTS, type RepeatVariant } from "../repeatVariants";
import { COPY_LABEL, useCopy } from "../useCopy";
import { clockTime } from "../useRetryCountdown";
import { RepeatMenu } from "./RepeatMenu";
import { HIDDEN_ON_TOUCH, QUIET_UNTIL_TURN, SHOWN_ON_TOUCH, TEXT_ACTION } from "./textAction";

const REPEAT_LABEL = "Repetir de otra forma";
const VARIANTS = Object.entries(REPEAT_VARIANTS) as [RepeatVariant, { label: string }][];

type Props = {
  /** El markdown de la respuesta; se copia sin la sintaxis. */
  text: string;
  /** El turno sigue llegando: la fila guarda su lugar pero no se ve. */
  streaming: boolean;
  /** La persona detuvo la respuesta: se dice en la fila y, en la última, se ofrece «Seguir». */
  canceled: boolean;
  /**
   * La respuesta se cortó porque la persona se fue de la pantalla, no porque
   * la detuviera: dice «Respuesta incompleta» en vez de «detenida».
   */
  leftScreen?: boolean;
  /** El modelo cortó la respuesta por largo: se dice y se ofrece «Seguir». */
  cut?: boolean;
  /** Es la última respuesta: sus botones se ven siempre; los de las viejas, al pasar o enfocar. */
  latest: boolean;
  /**
   * Vuelve a preguntar lo mismo y reemplaza esta respuesta; con una variante,
   * «Más corta» o «Más detallada». Solo lo recibe la última, cerrada entera;
   * sin esto no hay «Repetir».
   */
  onRegenerate?: ((variant?: RepeatVariant) => void) | undefined;
  /** Pide que siga desde donde cortó. Solo lo recibe la última, cortada por largo o detenida. */
  onContinue?: (() => void) | undefined;
  /** Hay otro envío o una toma de voz en curso: repetir o seguir ahora la pisaría. */
  actionsDisabled?: boolean;
  /**
   * El modo que eligió Ynara para esta respuesta (conversación en
   * «Automático», ADR-035). Va primero en la fila, siempre a la vista.
   */
  answeredIn?: ModeId | undefined;
  /** Abre la hoja para cambiar el modo de los próximos mensajes. */
  onModeClick?: (() => void) | undefined;
  /**
   * El modo es el mismo que el de la respuesta anterior y esta no es la
   * última: no se dibuja en reposo, como «Copiar» (aparece al pasar o enfocar).
   */
  modeQuiet?: boolean;
  /** Diseño nuevo: escuchar esta respuesta. `on`: es la que está sonando. */
  listen?: { on: boolean; toggle: () => void } | undefined;
  /** Diseño nuevo: cuándo se dio. En el celular la dice solo el lector (la pregunta ya la muestra). */
  at?: number | undefined;
};

/**
 * El pie de una respuesta: una fila callada, siempre de una línea (entra a
 * 320 px). «Copiar» en todas; en la última, «Repetir» (la misma pregunta otra
 * vez, en el mismo modo; su chevron ofrece «Más corta» y «Más detallada») o,
 * si el modelo la cortó por largo, «Respuesta cortada» con «Seguir»; si la
 * detuvo la persona, «Respuesta detenida» con «Seguir». En el diseño nuevo,
 * «Escuchar» lee esa respuesta y nada más (gasta la cuota de voz del día: solo si
 * la persona lo toca).
 * Mientras el turno llega, la fila ya ocupa su alto, invisible e inerte: al
 * cerrar el stream no empuja nada. En las respuestas viejas los botones no se
 * dibujan en reposo y aparecen al pasar o enfocar el turno; sin hover, siempre.
 *
 * En «Automático» la fila arranca con el modo que eligió Ynara: nodo hueco
 * (lo infirió Ynara, nadie lo confirmó) y nombre, en tinta suave. Se ve en la
 * última respuesta y donde el modo cambió; en las demás espera, como «Copiar».
 * Sin hover (táctil) no hay cómo revelarlo, así que el que espera ni se
 * dibuja ni ocupa lugar: «Copiar» arranca en el borde, como en la última.
 * Tocarlo abre la hoja de modos. Una respuesta de Bienestar se ve igual que
 * cualquier otra. Con «Respuesta cortada» o «detenida» queda solo el nodo, así
 * la fila entra en una línea a 320 px.
 */
export function AnswerFooter({
  text,
  streaming,
  canceled,
  leftScreen = false,
  cut = false,
  latest,
  onRegenerate,
  onContinue,
  actionsDisabled = false,
  answeredIn,
  onModeClick,
  modeQuiet = false,
  listen,
  at,
}: Props) {
  const { copy, onCopy } = useCopy(() => plainText(text));
  // Una respuesta que es solo código o un enlace no tiene nada que leer.
  const offersListen = listen !== undefined;
  const canListen = useMemo(() => offersListen && speakableText(text) !== "", [offersListen, text]);
  const listenLabel = listen?.on ? "Parar la lectura" : "Escuchar la respuesta";
  const mode = answeredIn ? MODE_BY_ID[answeredIn] : undefined;

  return (
    <div
      aria-hidden={streaming || undefined}
      inert={streaming || undefined}
      className={cn(
        "-ml-2 mt-1 flex min-h-11 min-w-0 items-center [@media(pointer:fine)]:min-h-8",
        streaming && "invisible",
      )}
    >
      {mode && onModeClick ? (
        <button
          type="button"
          onClick={onModeClick}
          aria-haspopup="dialog"
          aria-label={`Respondí en ${mode.label}. Elegir el modo de lo que sigue`}
          className={cn(
            TEXT_ACTION,
            "min-w-0 shrink gap-2",
            modeQuiet && cn(QUIET_UNTIL_TURN, HIDDEN_ON_TOUCH),
          )}
        >
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 rounded-[var(--radius-pill)] border"
            style={{ borderColor: mode.markVar }}
          />
          {canceled || cut ? null : <span className="truncate">{mode.label}</span>}
        </button>
      ) : null}
      <span className={cn("inline-flex", !latest && cn(QUIET_UNTIL_TURN, SHOWN_ON_TOUCH))}>
        <button
          type="button"
          onClick={onCopy}
          aria-label={copy === "idle" ? "Copiar la respuesta" : COPY_LABEL[copy]}
          className={cn(TEXT_ACTION, copy === "failed" && "text-[var(--color-error)]")}
        >
          {COPY_LABEL[copy]}
        </button>
        {listen && canListen ? (
          <Tooltip text={listenLabel}>
            <button
              type="button"
              onClick={listen.toggle}
              aria-label={listenLabel}
              className={cn(TEXT_ACTION, "min-w-11 justify-center [@media(pointer:fine)]:min-w-8")}
            >
              <KitIcon name={listen.on ? "detener" : "parlante"} size={16} />
            </button>
          </Tooltip>
        ) : null}
      </span>
      {onRegenerate ? (
        <>
          <button
            type="button"
            onClick={() => onRegenerate()}
            disabled={actionsDisabled}
            className={TEXT_ACTION}
          >
            Repetir
          </button>
          {FEATURES.newDesign ? (
            <Menu
              label={REPEAT_LABEL}
              // Debajo está el campo de escritura.
              side="top"
              items={VARIANTS.map(([variant, { label }]) => ({
                label,
                disabled: actionsDisabled,
                onSelect: () => onRegenerate(variant),
              }))}
              trigger={(props) => (
                <button
                  {...props}
                  type="button"
                  disabled={actionsDisabled}
                  aria-label={REPEAT_LABEL}
                  className={cn(
                    TEXT_ACTION,
                    "-ml-2 w-11 justify-center px-0 [@media(pointer:fine)]:w-8",
                  )}
                >
                  <KitIcon name="chevron" size={14} />
                </button>
              )}
            />
          ) : (
            <RepeatMenu onPick={onRegenerate} disabled={actionsDisabled} />
          )}
        </>
      ) : null}
      {canceled || cut ? (
        <>
          <p className="ml-2 min-w-0 truncate text-body-sm text-[var(--color-ink-soft)]">
            {canceled
              ? leftScreen
                ? "Respuesta incompleta"
                : "Respuesta detenida"
              : "Respuesta cortada"}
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
      {at !== undefined ? (
        <time
          dateTime={new Date(at).toISOString()}
          className="ml-auto shrink-0 pl-2 text-body-sm tabular-nums text-[var(--color-ink-soft)] max-[40rem]:sr-only"
        >
          {clockTime(at)}
        </time>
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
