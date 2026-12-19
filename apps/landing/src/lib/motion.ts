"use client";

import { useGSAP } from "@gsap/react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";

let registered = false;

/** Registra ScrollTrigger + SplitText una sola vez, client-side. */
export function registerGsap() {
  if (registered || typeof window === "undefined") return;
  gsap.registerPlugin(ScrollTrigger, SplitText);
  registered = true;
}

/**
 * Vuelve a medir lo que se mueve con el scroll. En celular no hay nada de eso, y ahí ni lo
 * llama: con pedírselo una vez, ScrollTrigger se queda trabajando en cada cuadro.
 */
export function refreshTriggers() {
  if (ScrollTrigger.getAll().length) ScrollTrigger.refresh();
}

/** ¿El usuario pidió menos movimiento? Siempre respetar. */
export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export const CALM = "(prefers-reduced-motion: no-preference)";

// Las secciones que se mueven con el scroll lo hacen solo en compu. Las mismas medidas están
// escritas en el CSS de cada una.
export const DESK = "(min-width: 900px) and (min-aspect-ratio: 1001/1000)";
export const WIDE = `${DESK} and ${CALM}`;

// En celular y tablet parada nada va atado al dedo: cada cosa se mueve sola al aparecer.
export const PHONE = "(max-width: 899px), (max-aspect-ratio: 1/1)";
export const ALONE = `(max-width: 899px) and ${CALM}, (max-aspect-ratio: 1/1) and ${CALM}`;

// Vocabulario de easing único — mismas curvas en todas las secciones.
export const EASE = "power3.out";
export const EASE_EXPO = "expo.out";
export const EASE_INOUT = "power2.inOut";

export { gsap, ScrollTrigger, SplitText, useGSAP };
