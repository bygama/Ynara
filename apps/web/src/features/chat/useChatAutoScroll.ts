"use client";

import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";

/** Px de tolerancia para considerar que estás "pegado al fondo". */
export const NEAR_BOTTOM_THRESHOLD = 96;

/**
 * Cuánto hay que subir para que aparezca «Ir al final»: un desliz chico no lo
 * hace aparecer y desaparecer.
 */
export const JUMP_BUTTON_THRESHOLD = 160;

/** El alto del fundido del hilo bajo el campo de escritura (24 px). */
export const THREAD_FADE_PX = 24;

/** Cuánto contenido queda debajo de lo visible, en px (0 o más). */
function gapBelow(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
}

/**
 * El fundido del borde de abajo del hilo: `--thread-under` va de 0 (nada
 * debajo, el texto llega nítido al campo) a 1 (hay contenido debajo, se funde
 * en 24 px). Se escribe directo en el estilo desde el scroll, sin re-render.
 */
function paintFade(el: HTMLElement) {
  el.style.setProperty("--thread-under", String(Math.min(1, gapBelow(el) / THREAD_FADE_PX)));
}

/**
 * True si el scroller está a `threshold` px o menos del fondo. Pura y sin DOM
 * a propósito: el cálculo de "¿sigue cerca del fondo?" es la lógica de riesgo
 * del auto-scroll y jsdom no tiene layout, así que se testea acá en aislamiento.
 * Un gap negativo (over-scroll elástico) también cuenta como "pegado al fondo".
 */
export function isNearBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold = NEAR_BOTTOM_THRESHOLD,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

export type UseChatAutoScroll = {
  /** Mostrar el botón "ir al final" (el usuario subió más de 160 px). */
  showJumpButton: boolean;
  /** Volver al fondo (instantáneo bajo reduced-motion, smooth si no). */
  jumpToBottom: () => void;
};

/**
 * Auto-scroll inteligente del chat (§10 / PR #9).
 *
 *  - Mientras estás pegado al fondo, el contenido nuevo (mensaje nuevo o el
 *    texto que crece token a token en el stream) te mantiene pegado al fondo.
 *  - Si scrolleás para arriba, NO te arrastra: pausa el pin y, pasados
 *    160 px, expone `showJumpButton`. Tocando el botón (o volviendo al fondo a
 *    mano) se reanuda.
 *  - El borde de abajo del hilo se funde solo cuando hay contenido debajo
 *    (`--thread-under`, ver `paintFade`).
 *
 * Scrollea NATIVO sobre el scroller propio del chat (marcado `data-lenis-prevent`):
 * Lenis maneja el `<main>` del shell, que en la vista de chat está inerte, así
 * que no hay que pasar por `lenis.scrollTo` ni pelear con su smooth-scroll
 * (DESIGN.md §16 #7, landmine (a)). El pin por crecimiento es instantáneo a
 * propósito (un smooth por token encadenaría animaciones y daría jank); el smooth
 * se reserva para el salto deliberado del botón.
 *
 * `growthKey` cambia cuando el contenido crece; dispara la re-evaluación del pin.
 * `mounted` dice si el scroller está en el DOM: una conversación que arranca
 * vacía lo monta con el primer mensaje, y los listeners se enganchan recién ahí.
 * `pinKey` es el id del turno en vuelo (o `null`): cuando sale uno nuevo (un
 * envío, un reintento, repetir o editar), el hilo baja al fondo y se vuelve a
 * pegar aunque la persona estuviera arriba, así ve su pregunta y la respuesta.
 * Mientras ese turno sigue en vuelo, subir se respeta.
 */
export function useChatAutoScroll(
  scrollerRef: RefObject<HTMLElement | null>,
  growthKey: unknown,
  mounted = true,
  pinKey: string | null = null,
): UseChatAutoScroll {
  const reduced = useReducedMotion();
  // ¿El usuario sigue "pegado al fondo"? Arranca en true a propósito: una
  // conversación recién abierta baja sola al último mensaje (UX de chat). Lo
  // actualiza el listener de scroll de forma SINCRÓNICA, así el pin del
  // crecimiento (que puede correr en el mismo frame que un token) lee siempre
  // la posición real y nunca arrastra contra un scroll-up reciente.
  const stuckRef = useRef(true);
  const [showJumpButton, setShowJumpButton] = useState(false);
  // El último turno en vuelo que ya re-pegó el hilo.
  const pinnedForRef = useRef(pinKey);

  const jumpToBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? "auto" : "smooth" });
    // Mover el foco al scroller (focusable vía tabIndex=-1) en vez de dejarlo
    // caer a <body> cuando el botón se desmonta: así el orden de tab sigue
    // siendo predecible (queda en la conversación, no en la raíz del documento).
    el.focus({ preventScroll: true });
    stuckRef.current = true;
    setShowJumpButton(false);
  }, [reduced, scrollerRef]);

  // Escucha el scroll del usuario. `stuckRef` se actualiza SINCRÓNICAMENTE (lo
  // lee el pin del crecimiento, que puede correr en el mismo frame que un
  // token): así nunca pinea contra un scroll-up reciente. El re-render del
  // botón sí se debouncea con rAF para no spamear setState por cada evento.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!mounted || !el) return;
    let raf = 0;
    const onScroll = () => {
      stuckRef.current = isNearBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
      paintFade(el);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setShowJumpButton(gapBelow(el) > JUMP_BUTTON_THRESHOLD);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollerRef, mounted]);

  // Cuando el scroller cambia de alto (el composer crece o se achica al
  // escribir, el teclado del celular, la ventana), el contenido no crece pero
  // el fondo se mueve: si seguías pegado, se re-pinea para que el hilo no se
  // corra. También se observa la columna de adentro: la respuesta sigue
  // creciendo mientras sus palabras entran, después del último token, y ese
  // crecimiento no cambia `growthKey`. Sin `ResizeObserver` (jsdom, navegadores
  // viejos) no hace nada.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!mounted || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stuckRef.current) el.scrollTop = el.scrollHeight;
      paintFade(el);
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [scrollerRef, mounted]);

  // Al crecer el contenido: si seguís pegado al fondo, mantenelo pegado (pin
  // instantáneo); si te despegaste, ofrecé el botón en vez de arrastrarte.
  // `useLayoutEffect` (no `useEffect`): corre ANTES del paint, así el token
  // nuevo no se ve un frame en la posición vieja antes de bajar (sin jitter).
  //
  // Deps = `[growthKey, pinKey]` a propósito (`pinKey`: un reintento vuelve a
  // mandar sin que el contenido crezca). Acá los dos linters PIDEN cosas opuestas
  // y no se pueden satisfacer a la vez:
  //  - biome (`useExhaustiveDependencies`) considera que `growthKey` (un valor
  //    `unknown` de scope externo cuya mutación no re-renderiza) no es una dep
  //    válida y querría removerlo, y a la vez pide AGREGAR `scrollerRef.current`
  //    → de ahí el `biome-ignore`, que debe quedar pegado al hook para surtir
  //    efecto.
  //  - react-doctor (`exhaustive-deps`) querría AGREGAR `scrollerRef`.
  // No hay arreglo de código que contente a ambos sin romper el disparo por
  // crecimiento: el effect DEBE leer `scrollerRef.current` para scrollear y
  // DEBE re-correr con `growthKey`. El effect lee el ref fresco en cada corrida
  // y no tiene cleanup que pueda leer un nodo stale, así que la advertencia de
  // react-doctor es un falso positivo. Suprimimos ambas: react-doctor primero y
  // la supresión de biome pegada al hook (orden requerido por biome).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `growthKey` es el disparador intencional (crecimiento del contenido); `scrollerRef` es estable y se lee fresco adentro.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // Salió un turno nuevo: se vuelve a pegar, esté donde esté la persona.
    if (pinKey !== pinnedForRef.current) {
      pinnedForRef.current = pinKey;
      if (pinKey !== null) stuckRef.current = true;
    }
    // El hilo también se achica (repetir o editar descartan lo que venía
    // después): si con eso el fondo quedó a la vista, se vuelve a pegar, y el
    // botón no queda flotando sobre una conversación que ya no scrollea.
    if (!stuckRef.current && isNearBottom(el.scrollHeight, el.scrollTop, el.clientHeight)) {
      stuckRef.current = true;
    }
    if (stuckRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
      setShowJumpButton(false);
    } else {
      setShowJumpButton(gapBelow(el) > JUMP_BUTTON_THRESHOLD);
    }
    paintFade(el);
    // react-doctor-disable-next-line react-doctor/exhaustive-deps
  }, [growthKey, pinKey]);

  return { showJumpButton, jumpToBottom };
}
