"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { useSidebarStore } from "@/stores/sidebar";

const noopSubscribe = () => () => {};

/**
 * Colapsar va por la TECLA física, no por el carácter: en los teclados en
 * español y latinoamericanos «\» sale con AltGr (o no tiene tecla propia), así
 * que `event.key` nunca sería «\» junto a ⌘/Ctrl. `Backslash` es la tecla al
 * lado del Enter en ANSI; `IntlBackslash`, la que está junto al Shift izquierdo
 * en ISO.
 */
const COLLAPSE_CODES = new Set(["Backslash", "IntlBackslash"]);

/** Mac, iPhone o iPad: ahí el modificador principal es ⌘, en el resto Ctrl. */
export function detectApple(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** `true` en plataformas de Apple. En el server, `false` (se muestra «Ctrl»). */
export function useIsApple(): boolean {
  return useSyncExternalStore(noopSubscribe, detectApple, () => false);
}

/**
 * Atajos globales de la barra lateral:
 *  - ⌘K / Ctrl+K → `/buscar`.
 *  - ⌘\ / Ctrl+\ → colapsar o expandir la barra.
 *
 * Solo con el modificador principal de la plataforma (⌘ en Apple, Ctrl en el
 * resto) y sin Shift ni Alt. Así no pisan la escritura: en un campo de texto
 * ninguna de esas combinaciones escribe ni edita (Ctrl+K en Mac sí borra hasta
 * el final de la línea, y por eso en Mac se ignora Ctrl). Tampoco corren
 * mientras se compone un carácter (IME) ni si otro handler ya lo tomó.
 */
export function useSidebarShortcuts(): void {
  const router = useRouter();
  const toggle = useSidebarStore((s) => s.toggle);

  useEffect(() => {
    const apple = detectApple();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.shiftKey || event.altKey) return;
      const primary = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primary) return;

      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        router.push("/buscar");
      } else if (COLLAPSE_CODES.has(event.code)) {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router, toggle]);
}
