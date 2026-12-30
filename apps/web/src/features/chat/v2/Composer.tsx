"use client";

import { CHAT_TEXT_MAX_LENGTH } from "@ynara/shared-schemas";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { KitIcon } from "@/components/kit/KitIcon";
import { Tooltip } from "@/components/kit/Tooltip";
import { useOnline } from "@/hooks/useOnline";
import { cn } from "@/lib/cn";
import { AI_NOTICE } from "../components/ChatComposer";
import { readDraft } from "../drafts";
import { quoteSummary, withQuote } from "../quote";
import { STOP_COMBO } from "../shortcuts";
import { useComposerDraft } from "../useComposerDraft";
import { useTouch } from "../useTouch";

/** El aria-label del campo: `ChatScreen` lo usa para llevar el foco («/», «Citar»). */
export const COMPOSER_LABEL = "Escribí tu mensaje";

/** Lo que dice la línea de abajo sin conexión. */
export const OFFLINE_NOTE = "Sin conexión. Lo que escribas queda acá.";

/** Un texto para dejar en el campo, sin mandarlo; cada pedido es un objeto nuevo. */
export type ComposerFill = { text: string };

/** Alto máximo del campo antes de scrollear adentro (demo: 180 px). */
const MAX_HEIGHT = 180;

/** Por qué el micrófono no responde con una respuesta en curso. */
const VOICE_WAITS = "Esperá a que Ynara termine de responder";

/** A cuántos caracteres del límite aparece el contador. */
const COUNTER_FROM = CHAT_TEXT_MAX_LENGTH - 300;

type Props = {
  onSend: (text: string) => void;
  /** Hay una respuesta en curso: no se manda otra; el botón pasa a «Detener». */
  busy?: boolean;
  onStop?: () => void;
  placeholder?: string;
  /** El selector de modo (o el modo fijo de la charla), al principio del campo. */
  modeControl?: ReactNode;
  /** Texto con el que arranca (un `?q=` desde Hoy). */
  initialText?: string;
  /**
   * Deja un texto en el campo (una sugerencia que escribe, una pregunta que se vuelve a
   * usar), con el foco al final. Si ya había algo escrito, va en un renglón aparte.
   */
  fill?: ComposerFill | null;
  /** La conversación del borrador: lo escrito y no mandado vuelve al recargar. */
  draftKey?: string;
  /** ↑ con el campo vacío: editar la última pregunta. */
  onEditLast?: () => void;
  /** El pasaje citado que sale con el próximo mensaje. */
  quote?: string | null;
  onRemoveQuote?: () => void;
  /** Un aviso breve para la línea de abajo («Respuesta copiada.»). */
  notice?: string | null;
  /** Todavía no hay charla: la línea de abajo dice que responde una IA. */
  showAiNotice?: boolean;
};

/**
 * El compositor del Chat en el diseño nuevo (demo `chat.js`): una pastilla con el
 * modo, el campo que crece hasta 180 px, el micrófono (abre la voz, solo por
 * `/v1/voice/*`) y enviar en el tinte del modo. Enter envía y Shift+Enter baja de
 * renglón; en táctil, Enter baja de renglón y se manda con el botón. Además, ↑ con el
 * campo vacío edita la última pregunta y Escape detiene la respuesta en curso. Lo escrito
 * queda como borrador de la charla.
 */
export function Composer({
  onSend,
  busy = false,
  onStop,
  placeholder = "Escribile a Ynara…",
  modeControl,
  initialText = "",
  fill = null,
  draftKey,
  onEditLast,
  quote = null,
  onRemoveQuote,
  notice = null,
  showAiNotice = false,
}: Props) {
  const [text, setText] = useState(() => initialText || (draftKey ? readDraft(draftKey) : ""));
  const draft = useComposerDraft(draftKey);
  const ref = useRef<HTMLTextAreaElement>(null);
  const online = useOnline();
  const touch = useTouch();
  const { openVoice } = useFrameActions();

  const resize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.classList.toggle("is-tall", el.scrollHeight > MAX_HEIGHT);
  }, []);

  // Una vez al montar: el borrador o el `?q=` pueden traer varias líneas.
  useEffect(() => {
    if (ref.current) resize(ref.current);
  }, [resize]);

  // Un `?q=` que llega escrito: el foco y el cursor al final, para seguir escribiendo.
  useEffect(() => {
    const el = ref.current;
    if (!el || !initialText) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [initialText]);

  // Lo que se pide dejar en el campo: el texto en el render, el foco después.
  const [filled, setFilled] = useState(fill);
  if (fill !== filled) {
    setFilled(fill);
    if (fill) setText((now) => (now.trim() ? `${now.trimEnd()}\n${fill.text}` : fill.text));
  }
  const { remember } = draft;
  useEffect(() => {
    const el = ref.current;
    if (!el || !filled) return;
    remember(el.value);
    resize(el);
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [filled, remember, resize]);

  const trimmed = text.trim();
  const length = withQuote(quote, text).length;
  const tooLong = length > CHAT_TEXT_MAX_LENGTH;
  // Un comienzo de frase («Cumplo años el ») sin completar no se manda.
  const unfinished = /\s$/.test(initialText) && text === initialText;
  const canSend = trimmed.length > 0 && !unfinished && !tooLong && !busy && online;

  const send = () => {
    if (!canSend) return;
    onSend(trimmed);
    setText("");
    draft.forget();
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      resize(el);
    });
  };

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.target.value);
    draft.remember(event.target.value);
    resize(event.target);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" && busy && onStop) {
      event.preventDefault();
      onStop();
      return;
    }
    if (event.key === "Enter" && !touch && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
      return;
    }
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (event.key === "ArrowUp" && plain && text === "" && onEditLast) {
      event.preventDefault();
      onEditLast();
    }
  };

  const note = notice ?? (online ? null : OFFLINE_NOTE) ?? (showAiNotice ? AI_NOTICE : null);

  return (
    <>
      {quote ? (
        <div className="y-chat-quote">
          <span>
            <span className="sr-only">Cita: </span>«{quoteSummary(quote)}»
          </span>
          <button
            type="button"
            className="y-icon-btn is-sm"
            aria-label="Quitar la cita"
            onClick={() => {
              onRemoveQuote?.();
              ref.current?.focus();
            }}
          >
            <KitIcon name="cerrar" size={16} />
          </button>
        </div>
      ) : null}
      <div className="y-chat-composer">
        {modeControl}
        <textarea
          ref={ref}
          value={text}
          onChange={onChange}
          onKeyDown={onKeyDown}
          rows={1}
          enterKeyHint={touch ? "enter" : "send"}
          aria-label={COMPOSER_LABEL}
          aria-keyshortcuts="/"
          placeholder={placeholder}
          // El anillo va en la pastilla entera (`:focus-within`), no en el campo.
          style={{ boxShadow: "none" }}
        />
        {length >= COUNTER_FROM ? (
          <span className={cn("y-chat-count", tooLong && "is-over")}>
            {length} / {CHAT_TEXT_MAX_LENGTH}
          </span>
        ) : null}
        <Tooltip text={busy ? VOICE_WAITS : "Hablar con Ynara"}>
          <button
            type="button"
            className="y-icon-btn"
            aria-label="Hablar con Ynara"
            aria-description={busy ? VOICE_WAITS : undefined}
            // Con una respuesta en curso, la voz espera (una toma la haría perder).
            aria-disabled={busy || undefined}
            onClick={(event) => {
              if (!busy) openVoice(event.currentTarget);
            }}
          >
            <KitIcon name="mic" />
          </button>
        </Tooltip>
        {busy && onStop ? (
          <Tooltip text="Detener" shortcut={STOP_COMBO.join(" ")}>
            <button
              type="button"
              className="y-send is-stop"
              aria-label="Detener"
              onClick={(event) => {
                // El segundo clic de un doble clic es del envío que acaba de salir.
                if (event.detail > 1) return;
                onStop();
                ref.current?.focus();
              }}
            >
              <KitIcon name="detener" size={16} />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className="y-send"
            aria-label="Enviar"
            disabled={!canSend}
            onClick={send}
          >
            <KitIcon name="flecha" size={18} />
          </button>
        )}
      </div>
      {/* La región viva existe siempre (así se anuncian los cambios); vacía no ocupa lugar. */}
      <p className={note ? "y-chat-note" : "sr-only"} aria-live="polite">
        {note}
      </p>
    </>
  );
}
