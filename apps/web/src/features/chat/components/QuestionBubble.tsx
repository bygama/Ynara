"use client";

import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useLongPress } from "@/hooks/useLongPress";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { splitQuote, withQuote } from "../quote";
import type { ChatUiMessage } from "../store";
import { COPY_LABEL, useCopy } from "../useCopy";
import { clockTime } from "../useRetryCountdown";
import { useTouch } from "../useTouch";
import { QUIET_UNTIL_TURN, TEXT_ACTION, TEXT_ACTION_COMPACT } from "./textAction";

type Props = {
  message: ChatUiMessage;
  /**
   * Manda la pregunta editada (el texto entero, con su cita si la tenía): se
   * descarta todo lo que vino después y se pregunta de nuevo. Sin esto no hay
   * «Editar».
   */
  onEdit?: ((text: string) => void) | undefined;
  /**
   * En lugar de `onEdit`, cuando Ynara ya hizo algo con esta pregunta: «Editar» sigue
   * ahí y al tocarlo se dice por qué no se puede, con la salida de usarla como
   * mensaje nuevo (que la lleva al campo de escritura, sin mandarla).
   */
  onReuse?: ((text: string) => void) | undefined;
  /**
   * Por qué no se puede editar ahora (otro envío o una toma de voz en curso),
   * o nada si se puede. Se dice en el botón, que sigue alcanzable con el Tab.
   */
  editBlockedReason?: string | undefined;
  /**
   * Cambia cuando se pide editarla desde el teclado (↑ en el campo vacío): abre
   * la edición como «Editar», y cancelarla devuelve el foco al campo.
   */
  editNonce?: number | undefined;
};

/** Lo que dice «Editar» en una pregunta con la que Ynara ya hizo algo. */
export const EDIT_LOCKED = "No se puede editar: Ynara ya hizo algo con este mensaje.";

/** El ancho más chico del campo al editar: una burbuja corta crece hasta acá. */
const FIELD_MIN_WIDTH = 240;

/**
 * Una pregunta larga se pliega a 6 líneas (`line-clamp-6`) con «Ver todo». Solo si pasa de 8:
 * plegar una de 7 esconde una línea a cambio de un botón.
 */
const FOLD_FROM_LINES = 8;

/** El alto de línea si el estilo no lo dice en px (`normal`): el de `text-body`. */
const FALLBACK_LINE_PX = 24;

/**
 * Si el texto pasa de `FOLD_FROM_LINES` líneas. Se mide en el DOM antes de
 * pintar (el pliegue no se ve aparecer) y otra vez si cambia el ancho.
 */
function useFoldable(text: string) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [foldable, setFoldable] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: se vuelve a medir cuando cambia el texto
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(el).lineHeight) || FALLBACK_LINE_PX;
      setFoldable(el.scrollHeight > line * FOLD_FROM_LINES);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return { ref, foldable };
}

/** El campo del texto de la composición, al que vuelve el foco después de mandar. */
const COMPOSER_FIELD = 'textarea[aria-label="Escribí tu mensaje"]';

/**
 * La pregunta de la persona: a la derecha, en un contenedor liviano, texto
 * plano. Si citó un pasaje, la cita va arriba, callada y entre comillas.
 *
 * Debajo, sus acciones: «Copiar» (lo que muestra la burbuja, sin la cita) y
 * «Editar». No se dibujan ni se tocan en reposo: aparecen al pasar o al
 * enfocar la pregunta y, en pantallas táctiles, al tocarla (un toque corto o
 * uno largo, `useLongPress`). Siguen en el orden del Tab y para el lector de
 * pantalla (`opacity`, nunca `display: none`). La fila no ocupa lugar propio: va fuera del flujo, en una franja de 24 px
 * debajo de la burbuja, así nada salta al aparecer y la respuesta queda a
 * 40 px (24 + el aire del hilo).
 *
 * Una pregunta de más de 8 líneas se pliega a 6, con «Ver todo» adentro de la
 * burbuja (y «Ver menos» para volver).
 *
 * «Editar» vuelve la burbuja un campo con el texto: Enter (o «Enviar») manda
 * la pregunta nueva y Escape (o «Cancelar») la deja como estaba, con el foco
 * de vuelta en «Editar» (o en el campo de escritura, si se abrió con ↑).
 */
export function QuestionBubble({ message, onEdit, onReuse, editBlockedReason, editNonce }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const lockedId = useId();
  const { held, quiet, props } = useLongPress(box, { revealOnTap: true });
  // El ancho de la burbuja al abrir el campo: el campo nace donde estaba ella.
  const [fieldWidth, setFieldWidth] = useState(0);
  const { quote, body } = splitQuote(message.text);
  const textId = useId();
  const { ref: textRef, foldable } = useFoldable(body);
  const [unfolded, setUnfolded] = useState(false);
  const folded = foldable && !unfolded;
  const { copy, onCopy } = useCopy(body);
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const [explaining, setExplaining] = useState(false);
  const explained = explaining && onReuse !== undefined;
  const reuseButton = useRef<HTMLButtonElement>(null);
  // Abierta desde el campo de escritura: al cancelar, el foco vuelve allá.
  const fromComposer = useRef(false);
  // El pedido que ya se atendió: el que llega al montar no abre nada.
  const seenNonce = useRef(editNonce);

  const closeEditing = () => {
    setDraft(null);
    const back = fromComposer.current;
    fromComposer.current = false;
    requestAnimationFrame(() =>
      back
        ? document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus()
        : editButton.current?.focus(),
    );
  };

  const send = (text: string) => {
    if (!onEdit) return;
    fromComposer.current = false;
    setDraft(null);
    onEdit(withQuote(quote, text));
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus(),
    );
  };

  const explain = () => {
    setExplaining(true);
    // El foco va a la salida: el lector oye la explicación, que la describe.
    requestAnimationFrame(() => reuseButton.current?.focus());
  };

  const startEditing = () => {
    if (editBlockedReason) return;
    if (onReuse) {
      explain();
      return;
    }
    setFieldWidth(bubble.current?.offsetWidth ?? 0);
    setDraft(body);
  };

  // ↑ en el campo vacío: el pedido llega de afuera (ChatScreen) como un número
  // nuevo; el ancho de la burbuja se mide en el DOM, por eso es un efecto.
  useEffect(() => {
    if (editNonce === seenNonce.current) return;
    seenNonce.current = editNonce;
    if (editNonce !== undefined && onReuse) {
      setExplaining(true);
      requestAnimationFrame(() => reuseButton.current?.focus());
      return;
    }
    if (editNonce === undefined || !onEdit || editBlockedReason || draft !== null) return;
    fromComposer.current = true;
    setFieldWidth(bubble.current?.offsetWidth ?? 0);
    setDraft(body);
  }, [editNonce, onEdit, onReuse, editBlockedReason, draft, body]);

  return (
    <div
      ref={box}
      data-held={held || undefined}
      className={cn(
        "group/turn relative flex flex-col items-end",
        !editing && "pb-6",
        quiet && "select-none [-webkit-touch-callout:none]",
      )}
      {...props}
    >
      {quote ? (
        <p className="mb-1 line-clamp-2 max-w-[85%] text-right text-body-sm text-[var(--color-ink-soft)]">
          <span className="sr-only">Cita: </span>«{quote}»
        </p>
      ) : null}
      {editing ? (
        <EditField
          width={fieldWidth}
          value={draft}
          maxLength={CHAT_TEXT_MAX_LENGTH - withQuote(quote, "").length}
          disabled={Boolean(editBlockedReason)}
          onChange={setDraft}
          onCancel={closeEditing}
          onSend={send}
        />
      ) : (
        <>
          {/* El relleno suave casi no se separa del lienzo (1,02:1 en marfil):
              el filete le da el borde. Borde y no sombra: la burbuja no flota. */}
          <div
            ref={bubble}
            className={cn(
              "max-w-[85%] whitespace-pre-wrap break-words rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-soft)] px-4 py-2 text-body text-[var(--color-ink)]",
              message.status === "sending" && "opacity-70",
              // Diseño nuevo: la burbuja propia con el tinte del modo al 12 % sobre
              // suave, sin filete y con el radio de la demo (DESIGN.md §2.5 y §4.2).
              FEATURES.newDesign &&
                "rounded-[18px_18px_4px_18px] border-transparent bg-[color-mix(in_srgb,var(--tint)_12%,var(--soft))] text-[var(--ink-deep)]",
            )}
          >
            <p ref={textRef} id={textId} className={cn(folded && "line-clamp-6")}>
              {body}
            </p>
            {foldable ? (
              <button
                type="button"
                onClick={() => setUnfolded((v) => !v)}
                aria-expanded={unfolded}
                aria-controls={textId}
                className={cn(
                  TEXT_ACTION,
                  TEXT_ACTION_COMPACT,
                  "-ml-2 text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
                )}
              >
                {unfolded ? "Ver menos" : "Ver todo"}
              </button>
            ) : null}
          </div>
          {explained ? (
            <div className="mt-1 flex max-w-[85%] flex-wrap items-center justify-end">
              <p id={lockedId} className="px-2 text-body-sm text-[var(--color-ink-soft)]">
                {EDIT_LOCKED}
              </p>
              <button
                ref={reuseButton}
                type="button"
                aria-describedby={lockedId}
                onClick={() => {
                  setExplaining(false);
                  onReuse?.(body);
                }}
                className={cn(
                  TEXT_ACTION,
                  "-mr-2 text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
                )}
              >
                Usar como mensaje nuevo
              </button>
            </div>
          ) : null}
          <div className="absolute right-0 bottom-0 flex h-6 items-center">
            <div
              className={cn(
                "flex h-6 items-center",
                FEATURES.newDesign ? "mr-1" : "-mr-2",
                QUIET_UNTIL_TURN,
                "group-data-[held=true]/turn:pointer-events-auto group-data-[held=true]/turn:opacity-100",
              )}
            >
              <button
                type="button"
                onClick={onCopy}
                aria-label={copy === "idle" ? "Copiar la pregunta" : COPY_LABEL[copy]}
                className={cn(
                  TEXT_ACTION,
                  TEXT_ACTION_COMPACT,
                  copy === "failed" && "text-[var(--color-error)]",
                )}
              >
                {COPY_LABEL[copy]}
              </button>
              {onEdit || onReuse ? (
                <button
                  ref={editButton}
                  type="button"
                  onClick={startEditing}
                  aria-disabled={editBlockedReason ? true : undefined}
                  aria-describedby={editBlockedReason ? reasonId : undefined}
                  title={editBlockedReason}
                  className={cn(
                    TEXT_ACTION,
                    TEXT_ACTION_COMPACT,
                    editBlockedReason &&
                      "cursor-not-allowed text-[var(--color-ink-faint)] hover:text-[var(--color-ink-faint)]",
                  )}
                >
                  Editar
                </button>
              ) : null}
              {editBlockedReason ? (
                <span id={reasonId} className="sr-only">
                  {editBlockedReason}
                </span>
              ) : null}
              <span aria-live="polite" className="sr-only">
                {copy === "idle" ? "" : COPY_LABEL[copy]}
              </span>
            </div>
            {FEATURES.newDesign && message.at !== undefined ? (
              <time
                dateTime={new Date(message.at).toISOString()}
                className="text-body-sm tabular-nums text-[var(--color-ink-soft)]"
              >
                {clockTime(message.at)}
              </time>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

/** El alto del campo es el de su texto; el `max-h` de CSS lo topea en seis líneas. */
function resize(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

type EditFieldProps = {
  /** El ancho que tenía la burbuja; el campo arranca ahí (y no más angosto que 240 px). */
  width: number;
  value: string;
  maxLength: number;
  disabled: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSend: (text: string) => void;
};

/**
 * La pregunta como campo: el mismo contenedor de la burbuja, alineado a la
 * derecha y del ancho que ella tenía (como mucho el 85 % de la columna, como
 * ella), así el borde no salta. Una burbuja corta crece hasta 240 px para que
 * haya lugar donde escribir. El anillo de foco de la casa va sobre la caja.
 * Crece con el texto hasta seis líneas y después scrollea adentro.
 */
function EditField({
  width,
  value,
  maxLength,
  disabled,
  onChange,
  onCancel,
  onSend,
}: EditFieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // En táctil, Enter baja de renglón y se manda con «Enviar» (diseño nuevo).
  const touch = useTouch() && FEATURES.newDesign;
  const trimmed = value.trim();
  const tooLong = value.length > maxLength;
  const canSend = trimmed.length > 0 && !tooLong && !disabled;

  // Al abrir: el foco en el campo, con el cursor al final y el alto del texto.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    resize(el);
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === "Enter" && !touch && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) onSend(trimmed);
    }
  };

  return (
    <div className="flex w-full flex-col items-end">
      <div
        style={{ width: `max(${width}px, min(85%, ${FIELD_MIN_WIDTH}px))` }}
        className="max-w-[85%] rounded-[var(--radius-md)] bg-[var(--color-bg-soft)] px-2 py-1 has-[textarea:focus-visible]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent-text)]"
      >
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            resize(e.target);
          }}
          onKeyDown={handleKeyDown}
          rows={1}
          enterKeyHint={touch ? "enter" : "send"}
          aria-label="Editá tu pregunta"
          aria-invalid={tooLong || undefined}
          style={{ boxShadow: "none" }}
          className="block max-h-[calc(1.5rem*6+1rem)] w-full resize-none overflow-y-auto bg-transparent px-2 py-1 text-body text-[var(--color-ink)]"
        />
      </div>
      {tooLong ? (
        <p className="mt-1 text-body-sm text-[var(--color-error)]">
          {`Pasa el límite de ${CHAT_TEXT_MAX_LENGTH}\u00a0caracteres.`}
        </p>
      ) : null}
      <div className="-mr-2 mt-1 flex min-h-11 items-center [@media(pointer:fine)]:min-h-8">
        <button type="button" onClick={onCancel} className={TEXT_ACTION}>
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => onSend(trimmed)}
          disabled={!canSend}
          aria-label="Enviar la pregunta editada"
          className={cn(
            TEXT_ACTION,
            "text-[var(--color-accent-text)] hover:text-[var(--color-accent-text)]",
          )}
        >
          Enviar
        </button>
      </div>
    </div>
  );
}
