"use client";

import { SESSION_TITLE_MAX_LENGTH } from "@ynara/core/features/chat";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

/** Cómo se dejó el campo: con una tecla (Enter o Escape) o porque el foco se fue. */
export type TitleFieldExit = "key" | "blur";

type Props = {
  value: string;
  /** Lo que se lee con el campo vacío (el nombre de relleno de la fila). */
  placeholder?: string;
  /** Guarda lo escrito (en blanco o igual, no cambia nada). */
  onSave: (text: string) => void;
  /** El campo se cierra: el que lo abrió decide adónde va el foco. */
  onExit: (how: TitleFieldExit) => void;
  className?: string;
};

/**
 * El título de una conversación, editado en el lugar de la fila: nace lleno y
 * seleccionado. Enter guarda, Escape deja el de antes y salir del campo
 * guarda; cada cosa pasa una sola vez. El largo se topea en el campo
 * (`maxLength`), así nunca hay un título que no se pueda guardar.
 */
export function ConversationTitleField({ value, placeholder, onSave, onExit, className }: Props) {
  const [text, setText] = useState(value);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  // Al abrir, el foco en el campo y el texto seleccionado. En el próximo frame:
  // la hoja que lo abrió devuelve el foco al cerrarse, y este gana.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const finish = (how: TitleFieldExit, save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(text);
    onExit(how);
  };

  return (
    <input
      ref={field}
      type="text"
      autoComplete="off"
      enterKeyHint="done"
      aria-label="Título de la conversación"
      maxLength={SESSION_TITLE_MAX_LENGTH}
      placeholder={placeholder}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish("blur", true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          finish("key", true);
        } else if (e.key === "Escape") {
          // El Escape del campo: deja el título de antes y no cierra nada más.
          e.preventDefault();
          finish("key", false);
        }
      }}
      className={cn(
        "min-w-0 flex-1 rounded-[var(--radius-sm)] bg-[var(--color-bg)] px-2 text-[var(--color-ink)] placeholder:text-[var(--color-ink-soft)]",
        className,
      )}
    />
  );
}
