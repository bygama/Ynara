"use client";

import { type FormEvent, forwardRef, useImperativeHandle, useRef, useState } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useStartChat } from "@/features/chat/useStartChat";
import { cn } from "@/lib/cn";
import { ModePicker, type ModePickerHandle } from "./ModePicker";
import { asksForReminder, reminderMode } from "./reminderMode";

/**
 * El campo global «Decile algo a Ynara…» (demo `main.js → dock`): flota abajo a
 * la izquierda del panel, desde 900 px, en todas las secciones menos Chat (que
 * trae su compositor). Lleva el selector de modo; al enviar abre una
 * charla nueva con ese texto (en Auto o en el modo elegido; lo que pide un
 * recordatorio, en uno que los crea). La voz vive en la muesca, no acá.
 *
 * Su manija abre el selector de modo (`open`) y deja un comienzo escrito, con el
 * foco y el cursor al final (`fill`), para los accesos que arrancan una frase
 * («Recordá que »). Nada se manda solo.
 */
export type GlobalFieldHandle = ModePickerHandle & { fill: (text: string) => void };

export const GlobalField = forwardRef<GlobalFieldHandle, { className?: string }>(
  function GlobalField({ className }, ref) {
    const [text, setText] = useState("");
    const pickerRef = useRef<ModePickerHandle>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    useImperativeHandle(
      ref,
      () => ({
        open: () => pickerRef.current?.open(),
        fill: (value: string) => {
          setText(value);
          const input = inputRef.current;
          if (!input) return;
          input.focus();
          // El valor llega con el render: el cursor va al final en el cuadro siguiente.
          requestAnimationFrame(() => input.setSelectionRange(value.length, value.length));
        },
      }),
      [],
    );
    const startChat = useStartChat();
    const mode = useNewChatMode();
    const hasText = text.trim().length > 0;

    const onSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const value = text.trim();
      if (!value) return;
      setText("");
      startChat(asksForReminder(value) ? reminderMode(mode) : mode, value, { send: true });
    };

    return (
      // El nombre lo vuelve una zona de la página: está fuera del `<main>`.
      <form
        aria-label="Pedirle algo a Ynara"
        className={cn("y-dock", hasText && "has-text", className)}
        onSubmit={onSubmit}
      >
        <ModePicker ref={pickerRef} />
        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
          placeholder="Decile algo a Ynara…"
          aria-label="Decile algo a Ynara"
          autoComplete="off"
          enterKeyHint="send"
        />
        <button type="submit" className="y-send" aria-label="Enviar" tabIndex={hasText ? 0 : -1}>
          <KitIcon name="flecha" size={18} />
        </button>
      </form>
    );
  },
);
