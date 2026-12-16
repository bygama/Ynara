"use client";

import { type PointerEvent, type RefObject, useEffect, useMemo, useRef } from "react";
import type { Point } from "../net";
import type { Size, View } from "../viewport";

/** Cuánto se mueve el puntero antes de que un toque sobre un punto sea un arrastre (y no un click). */
export const DRAG_THRESHOLD = 4;
/** Aire contra el borde del lienzo: un punto arrastrado no se pierde. */
const EDGE = 16;

type Options = {
  /** La vista de ahora (para pasar de px de pantalla a px del mundo). */
  view: RefObject<View>;
  /** El tamaño del mundo. */
  size: Size | null;
  /** Dónde está hoy cada punto, en el mundo. */
  positions: ReadonlyMap<string, Point>;
  /** Lo que se mueve con un punto: su `<g>` y el de su rótulo. */
  partsOf: (key: string) => readonly SVGGElement[];
  /** Los vínculos de un punto, con el extremo que le toca. */
  linesOf: (key: string) => readonly { el: SVGLineElement; end: 1 | 2 }[];
  swallowClick: RefObject<boolean>;
  onStart: (key: string) => void;
  /** Lo soltaron: queda en `at` (px del mundo). */
  onDrop: (key: string, at: Point) => void;
};

type Drag = {
  id: number;
  key: string;
  x: number;
  y: number;
  from: Point;
  at: Point;
  on: boolean;
  parts: readonly SVGGElement[];
  lines: readonly { el: SVGLineElement; end: 1 | 2 }[];
};

/**
 * Arrastrar un punto de la red (mouse y lápiz; con el dedo, tocar abre y el
 * arrastre es de la página). El punto y sus vínculos siguen al puntero cuadro a
 * cuadro, escribiendo en el DOM; el resto no se reacomoda. Recién al soltar se
 * avisa (`onDrop`) para que React guarde la posición. Menos de 4 px es un click.
 */
export function useNodeDrag({
  view,
  size,
  positions,
  partsOf,
  linesOf,
  swallowClick,
  onStart,
  onDrop,
}: Options) {
  const drag = useRef<Drag | null>(null);
  const paint = useRef<number | null>(null);
  const live = useRef({ size, positions, partsOf, linesOf, onStart, onDrop });
  useEffect(() => {
    live.current = { size, positions, partsOf, linesOf, onStart, onDrop };
  });
  useEffect(
    () => () => {
      if (paint.current !== null) cancelAnimationFrame(paint.current);
    },
    [],
  );

  return useMemo(() => {
    const apply = (d: Drag) => {
      const x = d.at.x.toFixed(1);
      const y = d.at.y.toFixed(1);
      for (const el of d.parts) el.style.transform = `translate(${x}px, ${y}px)`;
      for (const { el, end } of d.lines) {
        el.setAttribute(`x${end}`, x);
        el.setAttribute(`y${end}`, y);
      }
    };
    const flush = () => {
      paint.current = null;
      if (drag.current?.on) apply(drag.current);
    };
    const finish = (event: PointerEvent<SVGSVGElement>, swallow: boolean) => {
      const d = drag.current;
      if (!d || d.id !== event.pointerId) return false;
      drag.current = null;
      if (!d.on) return false;
      if (paint.current !== null) cancelAnimationFrame(paint.current);
      paint.current = null;
      apply(d);
      delete event.currentTarget.dataset.drag;
      for (const el of d.parts) delete el.dataset.dragging;
      if (swallow) {
        swallowClick.current = true;
        window.setTimeout(() => {
          swallowClick.current = false;
        }, 0);
      }
      live.current.onDrop(d.key, d.at);
      return true;
    };
    return {
      /** `true` si el toque es de un punto y queda a la espera de un arrastre. */
      begin(event: PointerEvent<SVGSVGElement>): boolean {
        if (event.pointerType === "touch" || event.button !== 0 || drag.current) return false;
        const key =
          event.target instanceof Element
            ? event.target.closest<SVGGElement>("[data-mem]")?.dataset.mem
            : undefined;
        const from = key ? live.current.positions.get(key) : undefined;
        if (!key || !from) return false;
        drag.current = {
          id: event.pointerId,
          key,
          x: event.clientX,
          y: event.clientY,
          from,
          at: from,
          on: false,
          parts: [],
          lines: [],
        };
        return true;
      },
      move(event: PointerEvent<SVGSVGElement>) {
        const d = drag.current;
        const box = live.current.size;
        if (!d || d.id !== event.pointerId || !box) return;
        const dx = event.clientX - d.x;
        const dy = event.clientY - d.y;
        if (!d.on) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
          d.on = true;
          d.parts = live.current.partsOf(d.key);
          d.lines = live.current.linesOf(d.key);
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Puntero sintético: el arrastre sigue igual sin captura.
          }
          event.currentTarget.dataset.drag = "";
          for (const el of d.parts) el.dataset.dragging = "";
          live.current.onStart(d.key);
        }
        const k = view.current.k || 1;
        d.at = {
          x: Math.min(box.width - EDGE, Math.max(EDGE, d.from.x + dx / k)),
          y: Math.min(box.height - EDGE, Math.max(EDGE, d.from.y + dy / k)),
        };
        if (paint.current === null) paint.current = requestAnimationFrame(flush);
      },
      end: (event: PointerEvent<SVGSVGElement>) => finish(event, true),
      cancel: (event: PointerEvent<SVGSVGElement>) => finish(event, false),
    };
  }, [view, swallowClick]);
}
