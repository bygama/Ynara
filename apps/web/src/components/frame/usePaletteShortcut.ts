"use client";

import { useEffect, useRef } from "react";
import { detectApple } from "@/components/sidebar/useSidebarShortcuts";

/**
 * ⌘K / Ctrl+K abre la paleta (el mismo atajo que en la app de siempre abre
 * `/buscar`). Solo con el modificador principal de la plataforma y sin Shift ni
 * Alt; no corre mientras se compone un carácter (IME), si la tecla se repite o si
 * otro handler ya la tomó.
 */
export function usePaletteShortcut(open: () => void): void {
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const apple = detectApple();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.shiftKey || event.altKey) return;
      const primary = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primary || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      openRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
