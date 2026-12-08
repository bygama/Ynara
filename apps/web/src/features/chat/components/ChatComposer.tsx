"use client";

import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import { Icon } from "@ynara/ui";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ModeId } from "@/components/ui/modes";
import { useOnline } from "@/hooks/useOnline";
import { cn } from "@/lib/cn";
import { readDraft } from "../drafts";
import { quoteSummary, withQuote } from "../quote";
import { useComposerDraft } from "../useComposerDraft";
import { isVoiceTakeBusy, type VoiceState } from "../useVoice";
import { DISC_BUTTON } from "./disc";
import { VoiceButton, voiceStatusText } from "./VoiceButton";

/**
 * Composer del chat: una sola caja (borde, sin sombra ni vidrio) con el texto
 * arriba y una fila de herramientas abajo: el selector de modo (`modeControl`)
 * y el switch de razonamiento a la izquierda; el contador (cerca del límite), el diamante de la voz y el botón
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
 *   "Detener" (si el padre pasa `onStop`) y Escape hace lo mismo. Detener
 *   devuelve el foco al campo, y el segundo clic de un doble clic sobre
 *   «Enviar» (que ya es «Detener») no corta la respuesta recién pedida.
 * - Solo una toma de voz en curso deshabilita el campo (un mensaje en el
 *   medio la haría perder).
 * - Al enviar OK, se limpia y el foco vuelve al textarea (encadenar con teclado).
 * - Una cita (un pasaje elegido de una respuesta con «Citar») va arriba del
 *   texto, como un chip con su ✕; sale con el próximo mensaje y cuenta para
 *   el límite.
 * - Con `draftKey`, lo escrito y no mandado queda como borrador de esa
 *   conversación (`useComposerDraft`): vuelve al cambiar de conversación y al
 *   recargar; mandar o vaciar el campo lo borra. La cita no se guarda.
 * - ↑ con el campo vacío edita la última pregunta (`onEditLast`).
 * - Sin conexión (`useOnline`), enviar se apaga y la línea de abajo dice por
 *   qué; lo escrito queda en el campo (y en el borrador).
 * - `refill` vuelve a poner un texto en el campo (una pregunta detenida antes
 *   de que llegara nada): el padre la manda solo si el campo está vacío.
 */
type Props = {
  onSend: (text: string) => void;
  busy: boolean;
  /** Modo de la sesión: elige el placeholder. */
  mode: ModeId;
  /** La conversación está en «Automático»: el campo no anticipa un modo. */
  auto?: boolean;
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
  /** El pasaje citado que sale con el próximo mensaje, o `null`. */
  quote?: string | null;
  /** Quita la cita (el ✕ del chip). */
  onRemoveQuote?: () => void;
  /** La conversación del borrador: sin esto, lo escrito no se guarda. */
  draftKey?: string;
  /** ↑ con el campo vacío: editar la última pregunta. */
  onEditLast?: () => void;
  /**
   * El selector de modo (`ChatModeButton`): el modo se elige donde se
   * escribe. Va primero en la fila de herramientas.
   */
  modeControl?: ReactNode;
  /**
   * Un aviso breve para la línea de abajo (p. ej. «Respuesta copiada.»):
   * ocupa el lugar del aviso de IA mientras dura; el estado de la voz le gana.
   */
  notice?: string | null;
  /**
   * Un texto para volver a poner en el campo; `key` cambia en cada pedido.
   * Reemplaza lo que hay: el padre lo manda solo con el campo vacío.
   */
  refill?: { text: string; key: number } | null;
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

/** En «Automático» (ADR-035) el campo no anticipa un modo. */
const AUTO_PLACEHOLDER = "¿Qué tenés en mente?";

export const AI_NOTICE = "Ynara responde con IA y se puede equivocar.";

/** Por qué enviar está apagado sin conexión. */
export const OFFLINE_NOTICE = "Sin conexión. Lo que escribas queda acá.";

export function ChatComposer({
  onSend,
  busy,
  mode,
  auto = false,
  onStop,
  initialText = "",
  showNotice = false,
  voice,
  quote = null,
  onRemoveQuote,
  draftKey,
  onEditLast,
  notice = null,
  modeControl,
  refill = null,
}: Props) {
  // El prefill de Hoy gana; si no hay, vuelve el borrador de la conversación.
  // Se lee una vez, al montar (el composer monta solo en cliente).
  const [text, setText] = useState(() => initialText || (draftKey ? readDraft(draftKey) : ""));
  const draft = useComposerDraft(draftKey);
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

  // Una pregunta que vuelve al campo: se escribe, se guarda como borrador y el
  // foco va al final del texto, listo para corregirla o mandarla.
  const refillKey = refill?.key;
  const refillText = refill?.text;
  const { remember } = draft;
  useEffect(() => {
    if (refillKey === undefined || refillText === undefined) return;
    setText(refillText);
    remember(refillText);
    const el = ref.current;
    if (!el) return;
    el.value = refillText;
    resize(el);
    el.focus();
    el.setSelectionRange(refillText.length, refillText.length);
  }, [refillKey, refillText, remember, resize]);

  const online = useOnline();
  const noticeId = useId();

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    draft.remember(e.target.value);
    resize(e.target);
  };

  const trimmed = text.trim();
  // Lo que sale es la cita más el texto: el límite y el contador cuentan los dos.
  const length = withQuote(quote, text).length;
  const tooLong = length > CHAT_TEXT_MAX_LENGTH;
  // Mientras hay una toma en curso (grabando, transcribiendo o esperando la
  // respuesta) el campo se bloquea: un mensaje escrito en el medio haría que
  // el chat descarte la toma. El pedido de permiso NO bloquea: si nadie lo
  // contesta, el texto tiene que seguir andando (ADR-029).
  const voiceBusy = isVoiceTakeBusy(voice?.state);
  const canSend = trimmed.length > 0 && !tooLong && !busy && !voiceBusy && online;

  const handleSend = () => {
    if (!canSend) return;
    onSend(trimmed);
    setText("");
    draft.forget();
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
      return;
    }
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (
      e.key === "ArrowUp" &&
      plain &&
      text === "" &&
      onEditLast &&
      !voiceBusy &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      onEditLast();
    }
  };

  const showCounter = length >= COUNTER_THRESHOLD;
  const showVoice = voice?.supported === true;
  // Un aviso breve (p. ej. «Respuesta copiada.») le gana a la voz mientras dura:
  // si no, una confirmación pedida con el teclado se perdería en silencio.
  const voiceStatus = voice && !notice ? voiceStatusText(voice.state) : "";
  const voiceProblem = voice?.state.kind === "error" || voice?.state.kind === "denied";

  return (
    <div className="flex flex-col">
      {/* La caja. Radio de 24 px, excepción al radio único de 12: es
          concéntrico con el disco de enviar (16 px de radio + 8 de relleno).
          El foco del texto dibuja el anillo doble de la casa sobre la caja,
          no sobre el textarea (por eso el textarea apaga el suyo). Los botones
          de adentro conservan su propio anillo de teclado. */}
      <div className="flex flex-col gap-2 rounded-[calc(var(--spacing)*6)] bg-[var(--color-bg)] p-2 elev-2 has-[textarea:focus-visible]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent-text),var(--elev-2)]">
        {quote ? (
          <QuoteChip
            quote={quote}
            onRemove={() => {
              onRemoveQuote?.();
              ref.current?.focus();
            }}
          />
        ) : null}
        <textarea
          ref={ref}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          // `readOnly` + `aria-disabled`, no `disabled`: un campo deshabilitado
          // pierde el foco (se cae al <body>) y la persona tiene que volver a él.
          readOnly={voiceBusy}
          aria-disabled={voiceBusy || undefined}
          rows={1}
          enterKeyHint="send"
          aria-label="Escribí tu mensaje"
          aria-keyshortcuts="/"
          placeholder={auto ? AUTO_PLACEHOLDER : PLACEHOLDER[mode]}
          // El anillo global (`:focus-visible`, fuera de capa) le gana a las
          // utilities; inline se apaga solo acá. El contorno transparente
          // global queda, y en colores forzados se ve.
          style={{ boxShadow: "none" }}
          className="block max-h-[calc(1.5rem*6+1rem)] w-full resize-none overflow-y-auto bg-transparent px-2 py-2 text-body text-[var(--color-ink)] placeholder:text-[var(--color-ink-soft)] aria-disabled:opacity-60"
        />
        <div className="flex items-center gap-2">
          {modeControl}
          {showCounter ? (
            <p
              className={cn(
                "ml-auto text-body-sm tabular-nums",
                tooLong ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
              )}
            >
              {length} / {CHAT_TEXT_MAX_LENGTH}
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
                onClick={(e) => {
                  // El segundo clic de un doble clic es del envío que acaba
                  // de salir: no corta la respuesta que arrancó.
                  if (e.detail > 1) return;
                  onStop();
                  // El botón se vuelve «Enviar» (apagado con el campo vacío):
                  // el foco no se cae a la página, vuelve al campo.
                  ref.current?.focus();
                }}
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
                aria-describedby={online ? undefined : noticeId}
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
          <p
            id={noticeId}
            aria-live="polite"
            className="min-h-[1lh] truncate text-[var(--color-ink-soft)]"
          >
            {notice ?? (online ? null : OFFLINE_NOTICE) ?? (showNotice ? AI_NOTICE : null)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * La cita que sale con el próximo mensaje: sus primeros 60 caracteres entre
 * comillas, sobre el suelo suave, y un ✕ que la quita. Entra con un fundido;
 * un lector la oye como «Cita: …».
 */
function QuoteChip({ quote, onRemove }: { quote: string; onRemove: () => void }) {
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1 self-start rounded-[var(--radius-pill)] bg-[var(--color-bg-soft)] pl-4 transition-opacity duration-[var(--duration-fade)] ease-[var(--ease-out-soft)] starting:opacity-0">
      <p className="min-w-0 truncate text-body-sm text-[var(--color-ink-soft)]">
        <span className="sr-only">Cita: </span>«{quoteSummary(quote)}»
      </p>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Quitar la cita"
        className={cn(DISC_BUTTON, "text-[var(--color-ink-soft)] hover:text-[var(--color-ink)]")}
      >
        <Icon name="cerrar" size={16} />
      </button>
    </div>
  );
}
