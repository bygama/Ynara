"use client";

import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import { Icon } from "@ynara/ui";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { isVoiceTakeBusy, type VoiceState } from "../useVoice";
import { ReasoningToggle } from "./ReasoningToggle";
import { VoiceButton, voiceStatusText } from "./VoiceButton";

/**
 * Composer del chat: textarea vivo (plan §4.2). Componente nuevo — NO toca el
 * `ChatInputDocked` de la home (eso es W5).
 *
 * - Enter envía; Shift+Enter inserta newline.
 * - Autosize hasta `MAX_ROWS` líneas, después scrollea.
 * - Vacío o solo-espacios → enviar deshabilitado.
 * - Límite ~4000 chars (`CHAT_TEXT_MAX_LENGTH`, mirror del backend M9). Se
 *   muestra un contador al acercarse y se bloquea el envío si se pasa.
 * - Mientras `busy` (esperando respuesta): textarea deshabilitado y el botón
 *   de enviar muta a "Detener" (si el padre pasa `onStop`), que cancela el
 *   stream en curso — el usuario nunca queda atrapado mirando una respuesta
 *   que no quiere.
 * - Al enviar OK, se limpia y el foco vuelve al textarea (encadenar con teclado).
 */
type Props = {
  onSend: (text: string) => void;
  busy: boolean;
  /** Modo de la sesión: tiñe el borde del composer y el botón de enviar. */
  mode: ModeId;
  /** Cancela el stream en curso. Si se pasa, el botón muta a "Detener" con `busy`. */
  onStop?: () => void;
  /** Prefill desde una recomendación de la home (W5). */
  initialText?: string;
  /**
   * Modo voz (ADR-029). Sin esto, o si el navegador no puede grabar, el
   * composer queda solo de texto.
   */
  voice?: { state: VoiceState; supported: boolean; onPress: () => void };
};

const MAX_ROWS = 8;
/** Alto de línea en px — debe matchear el line-height de `text-body`. */
const LINE_HEIGHT_PX = 24;
const MAX_HEIGHT_PX = LINE_HEIGHT_PX * MAX_ROWS;
/** A cuántos chars del límite empezamos a mostrar el contador. */
const COUNTER_THRESHOLD = CHAT_TEXT_MAX_LENGTH - 300;

export function ChatComposer({ onSend, busy, mode, onStop, initialText = "", voice }: Props) {
  const [text, setText] = useState(initialText);
  const ref = useRef<HTMLTextAreaElement>(null);
  const tintVar = MODE_BY_ID[mode].tintVar;
  // Fill (AA-safe) para el botón de enviar, que lleva el ícono blanco.
  const fillVar = MODE_BY_ID[mode].fillVar;

  // Autosize hasta MAX_ROWS; después scrollea internamente. Se corre en el
  // onChange (el textarea ya tiene el contenido nuevo, así que scrollHeight es
  // correcto y sin flicker) en vez de en un efecto — y una vez al montar para
  // el caso de `initialText` (prefill desde la home, W5).
  // `useCallback` con deps vacías: `resize` solo usa constantes de módulo, así
  // que es estable y el efecto de abajo corre una sola vez al montar (sizing
  // inicial para `initialText`) sin disparar el lint de deps exhaustivas.
  const resize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, []);

  useEffect(() => {
    if (ref.current) resize(ref.current);
  }, [resize]);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    resize(e.target);
  };

  const trimmed = text.trim();
  const tooLong = text.length > CHAT_TEXT_MAX_LENGTH;
  // Mientras hay una toma en curso (grabando, transcribiendo o esperando la
  // respuesta) el campo se bloquea: un mensaje escrito en el medio haría que
  // el chat descarte la toma. El pedido de permiso NO bloquea: si nadie lo
  // contesta, el texto tiene que seguir andando (ADR-029).
  const voiceBusy = isVoiceTakeBusy(voice?.state);
  const canSend = trimmed.length > 0 && !tooLong && !busy && !voiceBusy;

  const handleSend = () => {
    if (!canSend) return;
    onSend(trimmed);
    setText("");
    // Devolver el foco y resetear la altura al limpiar.
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      resize(el);
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const showCounter = text.length >= COUNTER_THRESHOLD;
  const showVoice = voice?.supported === true;
  const voiceStatus = voice ? voiceStatusText(voice.state) : "";

  return (
    <div className="flex flex-col gap-1">
      {/* Toolbar del composer: por ahora solo el switch display-only de
          "Ver razonamiento" (alineado a la derecha, sutil). */}
      <div className="flex items-center justify-end px-1">
        <ReasoningToggle />
      </div>
      {/* Estado de la voz, en su propia fila pegada al campo: en un celular
          compartir fila con el switch lo dejaba en una columna angosta. La
          región `aria-live` existe siempre (para que el lector de pantalla
          anuncie los cambios), pero vacía va `sr-only`: no ocupa lugar ni
          suma el gap del flex. */}
      {voice ? (
        <p
          aria-live="polite"
          className={cn(
            !voiceStatus && "sr-only",
            // `text-body-sm` y no `text-caption`: este es un aviso para leer,
            // no un rótulo (caption va en mayúsculas espaciadas).
            voiceStatus && "min-w-0 px-3 text-body-sm text-pretty",
            voiceStatus &&
              (voice.state.kind === "error" || voice.state.kind === "denied"
                ? "text-[var(--color-error)]"
                : "text-[var(--color-ink-soft)]"),
          )}
        >
          {voiceStatus}
        </p>
      ) : null}
      {/* Composer glassmorphism (mockup): borde teñido por modo + blur + sombra.
          El bg semitransparente deja ver el campo vivo por detrás. */}
      <div
        className="flex items-end gap-2 rounded-[24px] border p-2 pl-3 shadow-soft backdrop-blur-[10px] transition-colors"
        style={{
          backgroundColor: "var(--color-glass)",
          borderColor: `color-mix(in srgb, ${tintVar} 22%, var(--color-border))`,
        }}
      >
        <textarea
          ref={ref}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          disabled={busy || voiceBusy}
          rows={1}
          aria-label="Escribí tu mensaje"
          placeholder="Escribile a Ynara…"
          style={{ maxHeight: `${MAX_HEIGHT_PX}px` }}
          // `py-2.5` (10px) iguala el alto del textarea de una línea (24px de
          // line-height + 20px) al del botón redondo (`h-11` = 44px). Con el
          // contenedor en `items-end`, ambos miden lo mismo y el placeholder
          // queda centrado; al crecer el textarea, el botón sigue anclado abajo.
          // Sin focus ring en el composer (decisión de producto, igual que
          // ChatGPT): la clase `composer-field` (regla en globals.css) mata el
          // ring de marca global, que es unlayered y le gana a las utilities de
          // Tailwind. Al escribir solo se ve el caret; el resto de la app
          // conserva su focus ring accesible.
          className="composer-field text-body flex-1 resize-none bg-transparent px-2 py-2.5 text-[var(--color-ink)] placeholder:text-[var(--color-ink-soft)] outline-none disabled:opacity-60"
        />
        {showVoice && voice ? (
          <VoiceButton state={voice.state} mode={mode} onPress={voice.onPress} chatBusy={busy} />
        ) : null}
        {busy && onStop ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Detener"
            // Mientras streamea, el botón redondo muta a "Detener" (cancela el
            // stream) — sigue teñido por el modo, activo (no deshabilitado).
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-on-dark)] transition-[background-color,opacity] duration-[var(--duration-fast)]"
            style={{ backgroundColor: fillVar }}
          >
            <Icon name="detener" size={16} />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleSend}
            disabled={!canSend}
            aria-label="Enviar"
            // Botón redondo teñido por el modo de la sesión (mockup); gris cuando
            // está deshabilitado (vacío o esperando respuesta).
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-on-dark)] transition-[background-color,opacity] duration-[var(--duration-fast)] disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: canSend ? fillVar : "var(--color-border-strong)" }}
          >
            <Icon name="enviar" size={18} />
          </button>
        )}
      </div>
      {showCounter ? (
        <p
          className={cn(
            "px-2 text-right text-caption",
            tooLong ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
          )}
        >
          {text.length} / {CHAT_TEXT_MAX_LENGTH}
        </p>
      ) : null}
    </div>
  );
}
