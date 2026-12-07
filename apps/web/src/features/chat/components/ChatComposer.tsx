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
import type { ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import { isVoiceTakeBusy, type VoiceState } from "../useVoice";
import { DISC_BUTTON } from "./disc";
import { ReasoningToggle } from "./ReasoningToggle";
import { VoiceButton, voiceStatusText } from "./VoiceButton";

/**
 * Composer del chat: una sola caja (borde, sin sombra ni vidrio) con el texto
 * arriba y una fila de herramientas abajo: el switch de razonamiento a la
 * izquierda; el contador (cerca del límite), el diamante de la voz y el botón
 * redondo de enviar a la derecha. No hay «+»: Ynara todavía no adjunta nada.
 * Debajo, una línea con su alto reservado: en el chat vacío dice que responde
 * una IA; con voz, su estado; si no, queda en blanco.
 *
 * - Enter envía; Shift+Enter inserta newline; Enter durante una composición
 *   (IME, tecla muerta) es de la composición.
 * - Autosize hasta 6 líneas (`max-h`: 6 × 1.5rem + el relleno), después
 *   scrollea adentro: el composer nunca empuja la página más allá de ese tope.
 * - Vacío o solo-espacios → enviar queda quieto (deshabilitado, sin color);
 *   con texto se prende en el azul de acción.
 * - Límite ~4000 chars (`CHAT_TEXT_MAX_LENGTH`, mirror del backend M9). El
 *   contador aparece en la fila de herramientas (no suma una fila) al
 *   acercarse, y se bloquea el envío si se pasa.
 * - Mientras `busy` (esperando respuesta) se puede seguir escribiendo —el foco
 *   no se cae y el campo no se apaga—, pero no enviar: el botón muta a
 *   "Detener" (si el padre pasa `onStop`) y Escape hace lo mismo.
 * - Solo una toma de voz en curso deshabilita el campo (un mensaje en el
 *   medio la haría perder).
 * - Al enviar OK, se limpia y el foco vuelve al textarea (encadenar con teclado).
 */
type Props = {
  onSend: (text: string) => void;
  busy: boolean;
  /** Modo de la sesión: elige el placeholder. */
  mode: ModeId;
  /** Cancela el stream en curso. Si se pasa, el botón muta a "Detener" con `busy`. */
  onStop?: () => void;
  /** Prefill desde una recomendación de la home (W5). */
  initialText?: string;
  /** El chat está vacío: la línea de abajo dice que responde una IA. */
  showNotice?: boolean;
  /**
   * Modo voz (ADR-029). Sin esto, o si el navegador no puede grabar, el
   * composer queda solo de texto.
   */
  voice?: { state: VoiceState; supported: boolean; onPress: () => void };
};

/** A cuántos chars del límite empezamos a mostrar el contador. */
const COUNTER_THRESHOLD = CHAT_TEXT_MAX_LENGTH - 300;

const PLACEHOLDER: Record<ModeId, string> = {
  productividad: "¿Qué hay que resolver?",
  estudio: "¿Qué querés entender?",
  bienestar: "Contame cómo venís…",
  vida: "¿De qué tenés ganas de hablar?",
  memoria: "¿Qué querés recordar?",
};

export const AI_NOTICE = "Ynara responde con IA y se puede equivocar.";

export function ChatComposer({
  onSend,
  busy,
  mode,
  onStop,
  initialText = "",
  showNotice = false,
  voice,
}: Props) {
  const [text, setText] = useState(initialText);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Autosize: alto = contenido; el `max-h` de CSS lo topea en 6 líneas (y
  // sigue el tamaño de letra que eligió la persona, porque está en rem). Se
  // corre en el onChange (sin flicker) y una vez al montar por `initialText`.
  const resize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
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
    if (e.key === "Escape" && busy && onStop) {
      e.preventDefault();
      onStop();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const showCounter = text.length >= COUNTER_THRESHOLD;
  const showVoice = voice?.supported === true;
  const voiceStatus = voice ? voiceStatusText(voice.state) : "";
  const voiceProblem = voice?.state.kind === "error" || voice?.state.kind === "denied";

  return (
    <div className="flex flex-col">
      {/* La caja. Radio de 24 px, excepción al radio único de 12: es
          concéntrico con el disco de enviar (16 px de radio + 8 de relleno).
          El foco del texto dibuja el anillo doble de la casa sobre la caja,
          no sobre el textarea (por eso el textarea apaga el suyo). Los botones
          de adentro conservan su propio anillo de teclado. */}
      <div className="flex flex-col gap-2 rounded-[calc(var(--spacing)*6)] border border-[var(--color-border-strong)] bg-[var(--color-bg)] p-2 has-[textarea:focus-visible]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent-text)]">
        <textarea
          ref={ref}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          disabled={voiceBusy}
          rows={1}
          enterKeyHint="send"
          aria-label="Escribí tu mensaje"
          placeholder={PLACEHOLDER[mode]}
          // El anillo global (`:focus-visible`, fuera de capa) le gana a las
          // utilities; inline se apaga solo acá. El contorno transparente
          // global queda, y en colores forzados se ve.
          style={{ boxShadow: "none" }}
          className="block max-h-[calc(1.5rem*6+1rem)] w-full resize-none overflow-y-auto bg-transparent px-2 py-2 text-body text-[var(--color-ink)] placeholder:text-[var(--color-ink-soft)] disabled:opacity-60"
        />
        <div className="flex items-center gap-2">
          <ReasoningToggle />
          {showCounter ? (
            <p
              className={cn(
                "ml-auto text-body-sm tabular-nums",
                tooLong ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
              )}
            >
              {text.length} / {CHAT_TEXT_MAX_LENGTH}
            </p>
          ) : null}
          {/* `gap-4`: los toques de 44 px de los dos discos no se pisan. */}
          <div className={cn("flex shrink-0 items-center gap-4", !showCounter && "ml-auto")}>
            {showVoice && voice ? (
              <VoiceButton
                state={voice.state}
                mode={mode}
                onPress={voice.onPress}
                chatBusy={busy}
              />
            ) : null}
            {busy && onStop ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Detener"
                className={cn(DISC_BUTTON, "bg-[var(--color-ink)] text-[var(--color-bg)]")}
              >
                <Icon name="detener" size={16} />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSend}
                disabled={!canSend}
                aria-label="Enviar"
                className={cn(
                  DISC_BUTTON,
                  "disabled:cursor-not-allowed",
                  canSend
                    ? "bg-[var(--color-accent)] text-[var(--color-on-dark)] hover:bg-[var(--color-blue-flat-hover)]"
                    : "bg-[var(--color-bg-soft)] text-[var(--color-ink-soft)]",
                )}
              >
                <Icon name="enviar" size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      {/* Una línea debajo, siempre de un renglón (nunca empuja la caja). La
          región `aria-live` existe siempre (así el lector anuncia los
          cambios); vacía va `sr-only` y una línea en blanco —o el aviso de IA,
          en el chat vacío— guarda el lugar. Un estado largo se corta con «…»
          a la vista; el lector lo oye entero. */}
      <div className="px-4 pt-2 text-center text-body-sm">
        {voice ? (
          <p
            aria-live="polite"
            title={voiceStatus || undefined}
            className={cn(
              voiceStatus ? "truncate" : "sr-only",
              voiceProblem ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
            )}
          >
            {voiceStatus}
          </p>
        ) : null}
        {voiceStatus ? null : (
          <p className="min-h-[1lh] truncate text-[var(--color-ink-soft)]">
            {showNotice ? AI_NOTICE : null}
          </p>
        )}
      </div>
    </div>
  );
}
