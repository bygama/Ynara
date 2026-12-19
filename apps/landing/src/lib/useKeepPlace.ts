"use client";

import { useEffect } from "react";
import { WIDE } from "@/lib/motion";

/**
 * Al girar la tablet o el celular cambia la versión entera de la página, y en el cambio GSAP
 * vuelve al principio. Esto se acuerda de qué parte estabas mirando y te deja en la misma.
 */
export function useKeepPlace() {
  useEffect(() => {
    let part: Element | undefined;
    let at = 0; // en qué punto de esa parte
    let timer = 0;

    const note = () => {
      const middle = window.innerHeight / 2;
      const all = [...document.querySelectorAll("main section")];
      part = all.filter((el) => el.getBoundingClientRect().top <= middle).pop();
      if (!part) return;
      const box = part.getBoundingClientRect();
      at = Math.min(1, (middle - box.top) / box.height);
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(note, 160);
    };
    const onSwap = () => {
      window.clearTimeout(timer);
      const goal = part;
      const spot = at;
      if (!goal) return;
      const back = () => {
        const box = goal.getBoundingClientRect();
        window.scrollBy(0, box.top + box.height * spot - window.innerHeight / 2);
      };
      requestAnimationFrame(back);
      // GSAP vuelve a medir un ratito después de que la ventana cambia de tamaño.
      window.setTimeout(back, 420);
    };

    const wide = window.matchMedia(WIDE);
    window.addEventListener("scroll", onScroll, { passive: true });
    wide.addEventListener("change", onSwap);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      wide.removeEventListener("change", onSwap);
    };
  }, []);
}
