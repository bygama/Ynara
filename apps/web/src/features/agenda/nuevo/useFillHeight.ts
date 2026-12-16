"use client";

import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/** El corte del marco (DESIGN.md §7, `BREAKPOINTS`): desde acá el panel tiene alto propio. */
const FRAME = "(min-width: 56.25rem)";

/**
 * En el marco, el alto que le queda a `ref` hasta el pie del panel que lo contiene (su
 * primer ancestro que scrollea, menos su relleno de abajo, que es el lugar del campo
 * global y su velo). Lo escribe en `--fill-h` y lo devuelve en píxeles; en el celular,
 * `null` (ahí scrollea la página). Mide de nuevo cuando el panel cambia de tamaño y en
 * cada render: lo de arriba puede crecer (el aviso de la línea de estado).
 */
export function useFillHeight<T extends HTMLElement>(ref: RefObject<T | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  const measure = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    let scroller = box.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    const panel = scroller;
    const frame = typeof window.matchMedia === "function" ? window.matchMedia(FRAME) : null;
    const size = () => {
      if (!panel || !frame?.matches) {
        box.style.removeProperty("--fill-h");
        setHeight(null);
        return;
      }
      const end =
        panel.getBoundingClientRect().bottom - parseFloat(getComputedStyle(panel).paddingBottom);
      const px = Math.floor(end - box.getBoundingClientRect().top - panel.scrollTop);
      const next = `${px}px`;
      if (box.style.getPropertyValue("--fill-h") !== next) box.style.setProperty("--fill-h", next);
      setHeight(px);
    };
    measure.current = size;
    size();
    frame?.addEventListener?.("change", size);
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(size);
    if (panel) watch?.observe(panel);
    return () => {
      frame?.removeEventListener?.("change", size);
      watch?.disconnect();
      measure.current = () => {};
    };
  }, [ref]);
  // Sin dependencias a propósito: después de cada render (React no repinta si no cambió).
  useLayoutEffect(() => measure.current());

  return height;
}
