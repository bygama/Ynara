"use client";

import type { RefObject } from "react";
import { gsap, useGSAP, WIDE } from "@/lib/motion";

type Setup = (
  root: HTMLElement,
  wide: boolean,
) => {
  touch: (el: HTMLElement, lit: boolean) => void;
  undo: () => void;
};

/**
 * Le pone `data-lit` a cada cosa marcada con `data-touch` cuando la toca la punta del hilo,
 * que en compu va al 56 % de la ventana. En celular, donde no hay punta, se prenden solas al
 * aparecer y quedan así. Mientras tanto la sección lleva `data-moves`: si alguien pidió menos
 * movimiento no lo lleva, y todo se ve terminado desde el principio.
 */
export function useTouch(ref: RefObject<HTMLElement | null>, setup?: Setup) {
  useGSAP(
    () => {
      const root = ref.current;
      if (!root) return;
      const mm = gsap.matchMedia();
      mm.add({ moves: "(prefers-reduced-motion: no-preference)", wide: WIDE }, (context) => {
        const { moves, wide = false } = context.conditions ?? {};
        if (!moves) return;
        const extra = setup?.(root, wide);
        root.dataset.moves = "";
        // El margen de arriba es para que cuente también lo que quedó atrás al llegar de un salto.
        const watcher = new IntersectionObserver(
          (entries) => {
            for (const { target, boundingClientRect, rootBounds } of entries) {
              const lit = boundingClientRect.top < (rootBounds?.bottom ?? 0);
              if (!lit && !wide) continue;
              target.toggleAttribute("data-lit", lit);
              extra?.touch(target as HTMLElement, lit);
              if (!wide) watcher.unobserve(target);
            }
          },
          { rootMargin: `100000px 0px ${wide ? "-45.5%" : "-15%"} 0px`, threshold: [0, 1] },
        );
        for (const el of root.querySelectorAll("[data-touch]")) watcher.observe(el);
        return () => {
          watcher.disconnect();
          extra?.undo();
          for (const el of root.querySelectorAll("[data-lit]")) el.removeAttribute("data-lit");
          delete root.dataset.moves;
        };
      });
    },
    { scope: ref },
  );
}
