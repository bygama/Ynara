"use client";

import { useEffect, useRef } from "react";
import { useIsApple } from "@/components/sidebar/useSidebarShortcuts";
import { type ChatShortcut, whichShortcut } from "./shortcuts";

/** Un campo donde se escribe. */
const FIELDS =
  'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"]';

/** Una capa que atiende sus propias teclas: una hoja, un diálogo o un menú. */
const LAYERS = 'dialog, [role="dialog"], [role="menu"]';

/**
 * Qué hace cada atajo. `stop` devuelve si la tomó: Escape sin una respuesta en
 * curso sigue su camino sin `preventDefault`.
 */
export type ChatShortcutHandlers = Record<Exclude<ChatShortcut, "stop">, () => void> & {
  stop: () => boolean;
};

/**
 * Los atajos de la pantalla de conversación (`shortcuts.ts`), en `window`
 * mientras está montada. Una tecla que otro ya tomó (`defaultPrevented`, p. ej.
 * el Escape del campo o de la edición de una pregunta) no se vuelve a atender;
 * una que se toma se `preventDefault`-ea.
 */
export function useChatShortcuts(handlers: ChatShortcutHandlers): void {
  const apple = useIsApple();
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const shortcut = whichShortcut(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          repeat: event.repeat,
          composing: event.isComposing,
          inField: target?.closest(FIELDS) != null,
          inLayer: target?.closest(LAYERS) != null,
        },
        apple,
      );
      if (shortcut === null) return;
      if (shortcut === "stop") {
        if (latest.current.stop()) event.preventDefault();
        return;
      }
      latest.current[shortcut]();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [apple]);
}
