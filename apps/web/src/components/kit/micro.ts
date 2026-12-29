/**
 * Microinteracciones del diseño nuevo hechas en JS (demo `micro.js`), para lo
 * que pasa una vez y no se puede declarar con una clase: una fila nueva que
 * aparece, el rebote del tilde, el destello al cerrar el último pendiente. Todas
 * reciben `reduced` (de `useReducedMotion`) y, si es true, no animan.
 *
 * Para lo declarativo están las clases de kit.css: `.y-rise`, `.y-fade-in`,
 * `.y-stagger`, `.y-stagger-fade` y `.y-w` (titular por palabras).
 */

/** Las curvas de tokens.css, para `el.animate(...)`. Mismos pares duración/curva. */
const MOTION = {
  snappy: { duration: 250, easing: "var(--spring-snappy)" },
  smooth: { duration: 450, easing: "var(--spring-smooth)" },
  gentle: { duration: 600, easing: "var(--spring-gentle)" },
  pop: { duration: 500, easing: "var(--spring-pop)" },
  out: { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
} as const;

export type MotionName = keyof typeof MOTION;

/**
 * Duración y curva de un resorte. La curva es la del token resuelto en el
 * `<html>` (WAAPI no lee `var()`); sin tokens, la curva de salida.
 */
export function motion(name: MotionName): { duration: number; easing: string } {
  const { duration, easing } = MOTION[name];
  const token = /^var\((--[\w-]+)\)$/.exec(easing)?.[1];
  if (!token || typeof document === "undefined") return { duration, easing: MOTION.out.easing };
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return { duration, easing: value || MOTION.out.easing };
}

/** Una fila o un mensaje nuevo aparece desde abajo, una sola vez. */
export function appear(
  el: Element | null,
  { reduced, delay = 0, fade = false }: { reduced: boolean; delay?: number; fade?: boolean },
): void {
  if (!el || reduced || typeof el.animate !== "function") return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion("out"), delay, fill: "backwards" });
  if (!fade) {
    el.animate([{ transform: "translateY(8px)" }, { transform: "none" }], {
      ...motion("smooth"),
      delay,
      fill: "backwards",
    });
  }
}

/** Rebote chico (el círculo del tilde). */
export function pop(el: Element | null, { reduced }: { reduced: boolean }): void {
  if (!el || reduced || typeof el.animate !== "function") return;
  el.animate([{ scale: "0.85" }, { scale: "1" }], motion("pop"));
}

/** Un corrimiento corto de costado: lo que no se pudo mandar (un campo con error). */
export function nudge(el: Element | null, { reduced }: { reduced: boolean }): void {
  if (!el || reduced || typeof el.animate !== "function") return;
  el.animate([{ translate: "-6px 0" }, { translate: "0 0" }], motion("snappy"));
}

/** Destello sobrio en el color del modo, centrado en `el` (cerrar el último pendiente). */
export function glint(el: Element | null, { reduced }: { reduced: boolean }): void {
  if (!el || reduced) return;
  const r = el.getBoundingClientRect();
  const g = document.createElement("i");
  g.className = "y-glint";
  g.setAttribute("aria-hidden", "true");
  g.style.left = `${r.left + r.width / 2}px`;
  g.style.top = `${r.top + r.height / 2}px`;
  document.body.append(g);
  g.addEventListener("animationend", () => g.remove(), { once: true });
}

/**
 * Nombre de transición de vista para la continuidad entre pantallas (el nodo de
 * un evento que viaja a su hoja). Ponelo en el elemento viejo antes de
 * `startViewTransition` (`lib/viewTransition.ts`) y en el nuevo dentro del
 * update, con nombres únicos. Devuelve cómo sacarlo cuando termina.
 */
export function vtName(el: HTMLElement | null, name: string): () => void {
  if (!el) return () => {};
  el.style.setProperty("view-transition-name", name);
  return () => el.style.removeProperty("view-transition-name");
}
