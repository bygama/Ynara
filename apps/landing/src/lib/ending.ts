import { LOCKUP_VIEWBOX } from "@/components/ui/YnaraLockup";

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => n * n * (3 - 2 * n);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** El logo, con las medidas de su dibujo (`YnaraMark`): la cabeza y el medio de la figura. */
const HEAD = { y: 226.37, side: 169.3, soft: 0.1 };
const FIGURE = { x: 507.57, y: 510.3, wide: 777, tall: 807 };
/** Donde se separan los brazos: a qué altura está, y en qué parte del contorno de la figura. El
 *  pie queda justo a media vuelta, así los dos lados llegan juntos. */
const FORK = { y: 533.9, at: 0.7658 };

/** Qué pasa en cada parte del recorrido, que va de 0 a 1. */
const STEPS = {
  clear: [0, 0.15], // se van las preguntas
  lift: [0.02, 0.28], // el rombo se despega y sube hasta ser la cabeza del logo
  drop: [0.25, 0.35], // suelta el hilo, que baja hasta donde se separan los brazos
  trace: [0.35, 0.6], // y dibuja la figura por los dos lados a la vez
  light: [0.57, 0.82], // desde la cabeza se hace de día
  settle: [0.77, 1], // el logo va a su lugar y aparece lo demás
} as const;

export type Knot = { x: number; y: number; side: number };

/** El rombo, para recortar lo que se ve adentro. `soft` es cuánto se redondean las puntas. */
const diamond = (x: number, y: number, reach: number, soft: number) => {
  const cut = reach * soft;
  const round = cut * Math.SQRT2;
  const far = reach - cut;
  const turn = `A${round} ${round} 0 0 1`;
  return `path("M${x - cut} ${y - far}${turn} ${x + cut} ${y - far}L${x + far} ${y - cut}${turn} ${x + far} ${y + cut}L${x + cut} ${y + far}${turn} ${x - cut} ${y + far}L${x - far} ${y + cut}${turn} ${x - far} ${y - cut}Z")`;
};

/**
 * El final: el rombo que se guardó el hilo sube y es la cabeza del logo, lo suelta para dibujar
 * la figura, se hace de día desde ahí y queda Ynara en grande. Acá solo se dibuja cómo está todo en
 * cada punto del recorrido; quién lo mueve es `Thread`: el scroll en compu, y solo en celular.
 *
 * La luz es un recorte con forma de rombo. En celular, donde eso se traba, es un cuadrado liso
 * que se agranda (`lamp`).
 */
export function createEnding(closing: HTMLElement, asks: HTMLElement, lamp: HTMLElement | null) {
  const pick = <T extends Element>(css: string) => closing.querySelector(css) as T;
  const view = pick<HTMLElement>(".closing-view");
  const stage = pick<HTMLElement>(".closing-stage");
  const draw = pick<SVGSVGElement>(".closing-draw");
  const fall = pick<SVGPathElement>("[data-fall]");
  const body = pick<SVGPathElement>("[data-body]");
  const gem = pick<SVGGElement>("[data-gem]");
  const halo = pick<SVGCircleElement>("[data-gem] circle");
  const face = pick<SVGRectElement>("[data-gem] rect");
  const logo = pick<SVGSVGElement>(".closing-logo");
  const mark = pick<SVGGElement>(".closing-logo .ynara-lockup__mark");
  const name = pick<SVGPathElement>(".closing-logo .ynara-lockup__name");
  const page = document.documentElement;

  let last = -1;
  let wide = 0;
  let deep = 0; // el alto de la vista
  let shift = 0; // lo que la vista de día sobresale por arriba
  let spark = 1; // cuánto mide el cuadrado de luz antes de agrandarse
  let scale = 1; // cuánto mide cada medida del logo cuando está en grande
  let knot: Knot = { x: 0, y: 0, side: 0 };
  let head: Knot = { x: 0, y: 0, side: 0 };
  let foot = 0; // a qué altura va el medio de la figura
  let home = { x: 0, y: 0, scale: 1 }; // dónde queda el logo al final, y de qué tamaño

  /** Dónde está el rombo cuando empieza, contado desde la esquina de la vista. */
  const measure = (from: Knot) => {
    const box = view.getBoundingClientRect();
    wide = box.width;
    deep = box.height;
    shift = box.top - stage.getBoundingClientRect().top;
    spark = lamp?.offsetWidth || 1;
    const tall = Math.min(deep, window.innerHeight);
    scale = Math.min((wide * 0.66) / FIGURE.wide, (tall * 0.567) / FIGURE.tall);
    foot = tall * 0.455;
    knot = from;
    head = { x: wide / 2, y: foot + (HEAD.y - FIGURE.y) * scale, side: HEAD.side * scale };
    const end = logo.getBoundingClientRect();
    home = {
      x: end.left - box.left,
      y: end.top - box.top,
      scale: end.width / LOCKUP_VIEWBOX.w || 1,
    };
    if (lamp) {
      lamp.style.left = `${head.x}px`;
      lamp.style.top = `${head.y}px`;
    }
    const rest = Number.parseFloat(getComputedStyle(fall).strokeWidth) || 2;
    body.style.strokeWidth = `${rest / (scale || 1)}`;
    body.setAttribute(
      "transform",
      `translate(${head.x - FIGURE.x * scale} ${foot - FIGURE.y * scale}) scale(${scale})`,
    );
    last = -1;
  };

  const render = (at: number) => {
    if (at === last) return;
    last = at;
    const step = (name: keyof typeof STEPS) => {
      const [from, to] = STEPS[name];
      return clamp((at - from) / (to - from));
    };

    page.toggleAttribute("data-ending", at > 0);
    asks.style.setProperty("--rest", `${1 - step("clear")}`);
    asks.toggleAttribute("data-gone", step("clear") === 1);

    // El rombo sube solo, en curva: el hilo lo lleva guardado.
    const lift = step("lift");
    const up = smooth(lift);
    const x = mix(knot.x, head.x, smooth(clamp(lift * 1.2)));
    const y = mix(knot.y, head.y, smooth(clamp(lift * 1.2 - 0.2)));
    const side = mix(knot.side, head.side, up * up);
    gem.setAttribute("transform", `translate(${x} ${y})`);
    halo.setAttribute("r", `${side * 1.25}`);
    face.setAttribute("x", `${side / -2}`);
    face.setAttribute("y", `${side / -2}`);
    face.setAttribute("width", `${side}`);
    face.setAttribute("height", `${side}`);
    face.setAttribute("rx", `${side * mix(0.22, HEAD.soft, up)}`);

    // Baja como una gota de hilo: primero la punta y después la cola.
    const drop = step("drop");
    const under = head.y + head.side * Math.SQRT1_2;
    const fork = foot + (FORK.y - FIGURE.y) * scale;
    const front = mix(under, fork, smooth(clamp(drop * 1.7)));
    const back = mix(under, fork, smooth(clamp(drop * 1.7 - 0.7)));
    fall.setAttribute("d", front > back ? `M${head.x} ${back}V${front}` : "");

    // El contorno entero mide 1: el trazo crece para los dos lados desde donde se separan.
    const half = smooth(step("trace")) / 2;
    body.style.strokeDasharray = `${half * 2} ${1 - half * 2}`;
    body.style.strokeDashoffset = `${1 - FORK.at + half}`;
    body.style.visibility = half > 0 ? "visible" : "hidden";
    body.style.fillOpacity = `${half * 0.14}`;

    const light = step("light");
    const from = head.side * Math.SQRT1_2;
    const all = Math.max(head.x, wide - head.x) + Math.max(head.y, deep - head.y);
    const open = from + (all * 1.03 - from) * light * light;
    if (lamp) {
      lamp.style.transform = `rotate(45deg) scale(${(open * Math.SQRT2) / spark})`;
      stage.style.setProperty("--day", `${clamp(light * 3)}`);
      stage.style.opacity = light > 0 ? "1" : "0";
      stage.style.pointerEvents = light < 1 ? "none" : "";
    } else {
      const lit = diamond(head.x, head.y + shift, open, HEAD.soft);
      stage.style.clipPath = light <= 0 ? "inset(50%)" : light < 1 ? lit : "none";
    }
    draw.style.visibility = at > 0 && light < 1 ? "visible" : "hidden";
    const tone = light < 1 ? "navy" : "paper";
    if (closing.dataset.wipeTone !== tone) closing.dataset.wipeTone = tone;
    // Mientras la luz pasa por debajo del menú no hay color que se lea: se esconde un momento.
    const halfway = light > 0 && light < 1;
    page.toggleAttribute(
      "data-lighting",
      halfway && (!lamp || view.getBoundingClientRect().top < 80),
    );

    // Del grande y al medio a su lugar, en las medidas del dibujo del logo. El nombre viaja con la
    // figura, siempre a la misma distancia, y va apareciendo.
    const settle = step("settle");
    const go = smooth(settle);
    const size = mix(scale / home.scale, 1, go);
    const dx = LOCKUP_VIEWBOX.x + (head.x - home.x - FIGURE.x * scale) / home.scale;
    const dy = LOCKUP_VIEWBOX.y + (foot - home.y - FIGURE.y * scale) / home.scale;
    const place = `translate(${mix(dx, 0, go)} ${mix(dy, 0, go)}) scale(${size})`;
    mark.setAttribute("transform", place);
    name.setAttribute("transform", place);
    name.style.opacity = `${clamp(settle * 2.4 - 0.7)}`;
    stage.style.setProperty("--seen", `${settle}`);
  };

  const undo = () => {
    page.removeAttribute("data-ending");
    page.removeAttribute("data-lighting");
    asks.style.removeProperty("--rest");
    asks.removeAttribute("data-gone");
    closing.dataset.wipeTone = "paper";
    for (const el of [stage, draw, body, name, lamp]) el?.removeAttribute("style");
    for (const el of [mark, name, body, gem]) el.removeAttribute("transform");
    last = -1;
  };

  return { measure, render, undo };
}
