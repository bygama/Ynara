import { gsap } from "@/lib/motion";

/** Una parte de la pantalla de la app, en sus píxeles (390 de ancho), y qué renglón habla de ella:
 *  el número de dato, o `text` si es la frase de arriba. */
export type Tie = {
  part: { x: number; y: number; w: number; h: number };
  to: number | "text";
};

/** Cuánto ocupa la captura, en píxeles de la app. */
const APP = 390;
const SECONDS = 0.9;

/**
 * El hilo que va de una explicación a la parte del celular de la que habla, y le da la vuelta.
 * `beside` es con el texto al lado del celular; si no, está abajo y hay lugar para uno solo, que
 * sube flojo por el margen. Se mide en cada cuadro porque el texto se está acomodando mientras el
 * hilo sale: primero se mide todo y después se dibuja.
 */
export function createTies(item: HTMLElement, all: readonly Tie[], beside: boolean) {
  const svg = item.querySelector<SVGSVGElement>(".screens-ties");
  const app = item.querySelector<HTMLElement>(".phone-app");
  const text = item.querySelector<HTMLElement>(".screens-text p");
  const facts = [...item.querySelectorAll<HTMLElement>(".screens-text li")];
  const ties = beside ? all : all.slice(0, 1);
  const now = ties.map(() => ({ at: 0 }));
  const rows = ties.map(({ to }) => (to === "text" ? text : facts[to]));
  let frame = 0;

  const measure = () => {
    if (!svg || !app) return [];
    const box = svg.getBoundingClientRect();
    const screen = app.getBoundingClientRect();
    if (!box.width || !screen.width) return [];
    const k = screen.width / APP;
    return ties.flatMap(({ part }, i) => {
      const row = rows[i];
      if (!row) return [];
      const line = row.getBoundingClientRect();
      const font = Number.parseFloat(getComputedStyle(row).fontSize);
      const isText = row === text;
      // Los datos ya tienen su rombo; el de la frase lo pone el hilo, un poco afuera.
      const x0 = line.left - box.left + font * (isText ? -0.75 : beside ? 0.35 : 0.5);
      const y0 = line.top - box.top + font * 0.7;
      const left = screen.left - box.left + part.x * k;
      const top = screen.top - box.top + part.y * k;
      const w = part.w * k;
      const h = part.h * k;
      const r = Math.min(22 * k, w / 2, h / 2);
      const mid = top + h / 2;
      const right = left + w;
      const end = top + h;
      const arc = (x: number, y: number) => `A${r} ${r} 0 0 0 ${x} ${y}`;
      if (beside) {
        const pull = Math.max(18, (x0 - right) * 0.55);
        const d = `M${x0} ${y0}C${x0 - pull} ${y0} ${right + pull} ${mid} ${right} ${mid}V${top + r}${arc(right - r, top)}H${left + r}${arc(left, top + r)}V${end - r}${arc(left + r, end)}H${right - r}${arc(right, end - r)}V${mid}`;
        return [{ i, d, x0, y0, isText }];
      }
      // Por afuera del marco, en una sola curva.
      const out = screen.left - box.left - 26;
      const d = `M${x0} ${y0}C${out} ${y0 - 10} ${out} ${mid + 30} ${left} ${mid}V${end - r}${arc(left + r, end)}H${right - r}${arc(right, end - r)}V${top + r}${arc(right - r, top)}H${left + r}${arc(left, top + r)}V${mid}`;
      return [{ i, d, x0, y0, isText }];
    });
  };

  const draw = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const { i, d, x0, y0, isText } of measure()) {
      const line = svg?.children[i] as SVGGElement;
      const path = line.firstElementChild as SVGPathElement;
      const at = now[i]?.at ?? 0;
      path.setAttribute("d", d);
      path.style.strokeDashoffset = `${1 - at}`;
      line.style.visibility = at > 0 ? "visible" : "hidden";
      line.lastElementChild?.setAttribute(
        "transform",
        isText ? `translate(${x0} ${y0}) rotate(45)` : "scale(0)",
      );
      rows[i]?.toggleAttribute("data-tied", at > 0);
    }
  };
  // Se mueven varios a la vez, pero se dibuja una sola vez por cuadro.
  const ask = () => {
    frame ||= requestAnimationFrame(draw);
  };

  return {
    draw: ask,
    show: (wait: number) => {
      for (const [i, one] of now.entries()) {
        gsap.to(one, {
          at: 1,
          duration: SECONDS,
          delay: wait + i * 0.28,
          ease: "power2.inOut",
          overwrite: true,
          onUpdate: ask,
        });
      }
    },
    hide: () => {
      for (const one of now) {
        gsap.to(one, { at: 0, duration: 0.2, ease: "power1.in", overwrite: true, onUpdate: ask });
      }
    },
    /** De una, sin movimiento. */
    whole: () => {
      for (const one of now) one.at = 1;
      draw();
    },
    undo: () => {
      for (const one of now) {
        gsap.killTweensOf(one);
        one.at = 0;
      }
      draw();
    },
  };
}
