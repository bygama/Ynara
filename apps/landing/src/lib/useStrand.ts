"use client";

import type { RefObject } from "react";
import { CALM, gsap, PHONE, useGSAP } from "@/lib/motion";
import { createStrand } from "@/lib/strand";

type Line = {
  /** La forma, con las medidas del momento. */
  shape: () => string;
  /** Qué pasa a medida que avanza, de 0 a 1, y por dónde va la punta. */
  pass?: (at: number, tip: DOMPoint) => void;
  undo?: () => void;
};

export type Run = {
  /** El dibujo (`Strand`), y en qué pantallas corre: `DESK` o `PHONE`. */
  svg: string;
  where: string;
  /** Lo que tiene que aparecer en la ventana para que salga, y cuánto tiene que haber entrado. */
  trigger: string;
  margin: string;
  seconds: number;
  /** Qué parte se ve en cada momento, de 0 a 1: desde dónde y hasta dónde. Si no va, es todo lo
   *  que ya salió. */
  span?: (at: number) => readonly [from: number, to: number];
  /** Cómo es. `redraw` es para cuando la forma cambia por otra cosa, no porque avanza. */
  line: (root: HTMLElement, redraw: () => void) => Line;
};

/**
 * Un tramo del hilo que sale solo, de punta a punta, cuando aparece lo que sostiene. En compu
 * vuelve atrás si se sube; en celular pasa una sola vez. Sin movimiento está entero desde el
 * principio.
 */
export function useStrand(ref: RefObject<HTMLElement | null>, run: Run) {
  useGSAP(
    () => {
      const root = ref.current;
      const svg = root?.querySelector<SVGSVGElement>(run.svg);
      const trigger = root?.querySelector(run.trigger);
      if (!root || !svg || !trigger) return;
      const mm = gsap.matchMedia();
      mm.add({ here: run.where, moves: CALM }, (context) => {
        const { here, moves } = context.conditions ?? {};
        if (!here) return;
        const once = run.where === PHONE;
        const strand = createStrand(svg);
        const now = { at: moves ? 0 : 1 };
        const draw = () => {
          const [from, to] = run.span?.(now.at) ?? [0, now.at];
          // Sin movimiento se ve cómo queda: si el rombo ya se lo guardó, no hay nada que dibujar.
          if (!moves && from >= to) return;
          const length = strand.shape(line.shape());
          if (moves) return strand.draw(length * to, length * from);
          strand.whole();
        };
        const line = run.line(root, draw);
        const advance = () => {
          const tip = draw();
          if (tip) line.pass?.(now.at, tip);
        };
        const sizes = new ResizeObserver(advance);
        sizes.observe(root);
        const trip = gsap.to(now, {
          at: 1,
          duration: run.seconds,
          ease: "sine.inOut",
          paused: true,
          onUpdate: advance,
        });
        const watcher = new IntersectionObserver(
          ([entry]) => {
            if (!entry) return;
            if (entry.boundingClientRect.top < (entry.rootBounds?.bottom ?? 0)) {
              trip.timeScale(1).play();
              if (once) watcher.disconnect();
            } else if (!once) trip.timeScale(2).reverse(); // ya se vio: vuelve más rápido
          },
          { rootMargin: `100000px 0px ${run.margin} 0px`, threshold: [0, 1] },
        );
        if (moves) watcher.observe(trigger);
        return () => {
          watcher.disconnect();
          sizes.disconnect();
          trip.kill();
          line.undo?.();
          strand.undo();
        };
      });
    },
    { scope: ref },
  );
}
