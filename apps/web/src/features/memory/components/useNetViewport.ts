"use client";

import {
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { Point } from "../net";
import {
  clampView,
  durationFrom,
  easingFrom,
  HOME,
  LABELS_ZOOM,
  mix,
  panBy,
  pinch,
  type Size,
  sameView,
  type View,
  wheelFactor,
  zoomAt,
} from "../viewport";

/** Cuánto se mueve el puntero antes de que un toque sobre el fondo sea un arrastre. */
const PAN_THRESHOLD = 3;

type Options = {
  svgRef: RefObject<SVGSVGElement | null>;
  /** El grupo que lleva el `transform` de la vista. */
  layerRef: RefObject<SVGGElement | null>;
  /** El tamaño del lienzo en px; `null` mientras no se conoce. */
  size: Size | null;
  reduced: boolean;
  /** Tras un arrastre, el `click` que sigue no cuenta. */
  swallowClick: RefObject<boolean>;
  /** La vista cambió (para habilitar o no los controles). No corre por cuadro si no cambia nada. */
  onChange?: (view: View) => void;
};

export type NetViewport = {
  /** La vista de ahora (la que se ve, también a mitad de un movimiento). */
  view: RefObject<View>;
  /** Va a una vista. Con `animate`, con el resorte suave (interrumpible); si no, al instante. */
  go: (target: View, animate: boolean) => void;
  /** Acerca (`factor` > 1) o aleja hacia `anchor` (px del lienzo; sin él, el centro). */
  zoomBy: (factor: number, anchor: Point | null, animate: boolean) => void;
  handlers: {
    onPointerDown: (event: PointerEvent<SVGSVGElement>) => void;
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => void;
    onPointerUp: (event: PointerEvent<SVGSVGElement>) => void;
    onPointerCancel: (event: PointerEvent<SVGSVGElement>) => void;
  };
};

/** ¿El evento cayó sobre un punto de la red (y no sobre el fondo)? */
export const onNode = (target: EventTarget | null) =>
  target instanceof Element && target.closest("[data-mem]") !== null;

/**
 * El lienzo que se recorre: la vista (posición y zoom) vive en un ref y se
 * escribe derecho al DOM (un `transform` en el grupo y `--mem-k` en el `<svg>`,
 * con la que los puntos y los rótulos se contra-escalan). Nada de esto pasa por
 * el estado de React.
 *
 * - Arrastrar el fondo lo mueve (mouse y lápiz; con el dedo, solo con zoom > 1:
 *   en reposo el dedo scrollea la página).
 * - Ctrl o ⌘ + rueda (y el pellizco del trackpad, que llega igual) acercan hacia
 *   el cursor. La rueda sola no se toca.
 * - Dos dedos pellizcan.
 *
 * Lo que la persona hace con la mano va sin transición (sigue al puntero); los
 * saltos (botones, encuadrar) van con el resorte suave y se pueden interrumpir.
 */
export function useNetViewport({
  svgRef,
  layerRef,
  size,
  reduced,
  swallowClick,
  onChange,
}: Options): NetViewport {
  const view = useRef<View>(HOME);
  const sizeRef = useRef<Size | null>(size);
  const reducedRef = useRef(reduced);
  const changeRef = useRef(onChange);
  const tween = useRef<number | null>(null);
  const paint = useRef<number | null>(null);
  const touches = useRef(new Map<number, Point>());
  const pan = useRef<{ id: number; x: number; y: number; moved: number; on: boolean } | null>(null);
  const origin = useRef<Point>({ x: 0, y: 0 });

  /** Escribe la vista en el DOM. */
  const flush = useCallback(() => {
    paint.current = null;
    const svg = svgRef.current;
    const layer = layerRef.current;
    if (!svg || !layer) return;
    const { x, y, k } = view.current;
    layer.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${k.toFixed(4)})`;
    svg.style.setProperty("--mem-k", k.toFixed(4));
    // Banderas para el CSS: rótulos de todos desde cierto zoom, y con zoom > 1 el
    // dedo mueve el lienzo en vez de la página.
    if (k >= LABELS_ZOOM) svg.dataset.zoom = "close";
    else delete svg.dataset.zoom;
    if (k > 1.001) svg.dataset.free = "";
    else delete svg.dataset.free;
    changeRef.current?.(view.current);
  }, [svgRef, layerRef]);

  const stop = useCallback(() => {
    if (tween.current !== null) cancelAnimationFrame(tween.current);
    tween.current = null;
  }, []);

  /** La vista nueva ya vale; el DOM se escribe una vez por cuadro. */
  const follow = useCallback(
    (next: View) => {
      view.current = next;
      if (paint.current === null) paint.current = requestAnimationFrame(flush);
    },
    [flush],
  );

  const go = useCallback(
    (target: View, animate: boolean) => {
      stop();
      const box = sizeRef.current;
      const svg = svgRef.current;
      if (!box || !svg) return;
      const to = clampView(target, box);
      const from = view.current;
      if (!animate || reducedRef.current || sameView(from, to)) {
        view.current = to;
        if (paint.current !== null) cancelAnimationFrame(paint.current);
        flush();
        return;
      }
      // El par suave de la casa, leído de los tokens (WAAPI y rAF no leen `var()`).
      const style = getComputedStyle(svg);
      const duration = durationFrom(style.getPropertyValue("--d-smooth"), 450);
      const ease = easingFrom(style.getPropertyValue("--spring-smooth"));
      const started = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - started) / duration);
        view.current = t >= 1 ? to : mix(from, to, ease(t), box);
        flush();
        tween.current = t >= 1 ? null : requestAnimationFrame(step);
      };
      tween.current = requestAnimationFrame(step);
    },
    [flush, stop, svgRef],
  );

  const zoomBy = useCallback(
    (factor: number, anchor: Point | null, animate: boolean) => {
      const box = sizeRef.current;
      if (!box) return;
      const at = anchor ?? { x: box.width / 2, y: box.height / 2 };
      go(zoomAt(view.current, at, view.current.k * factor, box), animate);
    },
    [go],
  );

  // Lo último de cada render, para los manejadores (que no se vuelven a crear).
  useLayoutEffect(() => {
    reducedRef.current = reduced;
    changeRef.current = onChange;
  }, [reduced, onChange]);

  // Si el lienzo cambia de tamaño, la vista se queda adentro de sus límites.
  useLayoutEffect(() => {
    sizeRef.current = size;
    if (!size) return;
    const next = clampView(view.current, size);
    if (sameView(next, view.current)) return;
    stop();
    view.current = next;
    flush();
  }, [size, flush, stop]);

  // La rueda con Ctrl o ⌘ (y el pellizco del trackpad). Listener nativo: React
  // registra la rueda como pasiva y ahí no se puede frenar el zoom de la página.
  // Con dos dedos en la pantalla tampoco scrollea la página (`touch-action:
  // pan-y` deja pasar ese gesto si no).
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      const box = sizeRef.current;
      if (!box || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
      const rect = svg.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const k = view.current.k * wheelFactor(event.deltaY, event.deltaMode);
      follow(zoomAt(view.current, at, k, box));
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length > 1 && event.cancelable) event.preventDefault();
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("touchmove", onTouchMove);
    };
  }, [svgRef, follow, stop]);

  useEffect(
    () => () => {
      if (tween.current !== null) cancelAnimationFrame(tween.current);
      if (paint.current !== null) cancelAnimationFrame(paint.current);
    },
    [],
  );

  const handlers = useMemo(() => {
    const local = (event: { clientX: number; clientY: number }): Point => ({
      x: event.clientX - origin.current.x,
      y: event.clientY - origin.current.y,
    });
    const capture = (svg: SVGSVGElement, id: number) => {
      try {
        svg.setPointerCapture(id);
      } catch {
        // Puntero sintético: el gesto sigue igual sin captura.
      }
    };
    const end = (event: PointerEvent<SVGSVGElement>) => {
      touches.current.delete(event.pointerId);
      const p = pan.current;
      if (!p || p.id !== event.pointerId) return;
      pan.current = null;
      if (!p.on) return;
      delete event.currentTarget.dataset.pan;
      // El click que sigue a un arrastre no abre ni elige nada.
      swallowClick.current = true;
      window.setTimeout(() => {
        swallowClick.current = false;
      }, 0);
    };
    return {
      onPointerDown(event: PointerEvent<SVGSVGElement>) {
        const svg = event.currentTarget;
        const rect = svg.getBoundingClientRect();
        origin.current = { x: rect.left, y: rect.top };
        if (event.pointerType === "touch") {
          touches.current.set(event.pointerId, local(event));
          if (touches.current.size === 2) {
            // Pellizco: los dos dedos son del lienzo.
            stop();
            pan.current = null;
            for (const id of touches.current.keys()) capture(svg, id);
            return;
          }
          // Un dedo: mueve el lienzo solo si ya hay zoom; si no, scrollea la página.
          if (view.current.k <= 1.001) return;
        } else if (event.button !== 0 || onNode(event.target)) {
          return;
        }
        pan.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          moved: 0,
          on: false,
        };
      },
      onPointerMove(event: PointerEvent<SVGSVGElement>) {
        const box = sizeRef.current;
        if (!box) return;
        const held = touches.current;
        if (held.size === 2 && held.has(event.pointerId)) {
          const [a0, b0] = [...held.values()];
          held.set(event.pointerId, local(event));
          const [a1, b1] = [...held.values()];
          if (a0 && b0 && a1 && b1) follow(pinch(view.current, a0, b0, a1, b1, box));
          return;
        }
        if (held.has(event.pointerId)) held.set(event.pointerId, local(event));
        const p = pan.current;
        if (!p || p.id !== event.pointerId) return;
        const dx = event.clientX - p.x;
        const dy = event.clientY - p.y;
        p.x = event.clientX;
        p.y = event.clientY;
        if (!p.on) {
          p.moved += Math.hypot(dx, dy);
          if (p.moved < PAN_THRESHOLD) return;
          p.on = true;
          stop();
          capture(event.currentTarget, event.pointerId);
          event.currentTarget.dataset.pan = "";
        }
        follow(panBy(view.current, dx, dy, box));
      },
      onPointerUp: end,
      onPointerCancel: end,
    };
  }, [follow, stop, swallowClick]);

  return { view, go, zoomBy, handlers };
}
