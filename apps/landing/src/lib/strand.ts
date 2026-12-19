import { gsap } from "@/lib/motion";

/** El rombo sale del azul de la app y se va poniendo del violeta de la marca: de 0 a 1. */
export function gemTint() {
  const token = getComputedStyle(document.documentElement);
  const [blue, violet] = ["--c-blue", "--c-violet"].map((name) => token.getPropertyValue(name));
  return gsap.utils.interpolate(blue?.trim() ?? "", violet?.trim() ?? "");
}

/** Cuánto se atrasa el hilo suelto con respecto al scroll, en milisegundos. */
const DRAG = 110;

/**
 * Persigue al scroll con un poquito de atraso: en las vueltas hay mucho más hilo que pantalla, y
 * de golpe saltaría. `tame` acorta ese atraso donde el tramo se empalma con otro, y `pace` es lo
 * más rápido que puede ir, por segundo, para lo que hay que llegar a ver.
 */
export function createChase(
  render: (at: number) => void,
  tame: (at: number, goal: number) => number,
  pace = Number.POSITIVE_INFINITY,
) {
  let at = 0;
  let goal = 0;
  let running = false;
  const stop = () => {
    running = false;
    gsap.ticker.remove(step);
  };
  const step = (_time: number, delta: number) => {
    const gap = goal - at;
    const most = (pace * delta) / 1000;
    const move = Math.min(most, Math.max(-most, gap * (1 - Math.exp(-delta / DRAG))));
    at = Math.abs(gap) < 0.5 ? goal : tame(at + move, goal);
    render(at);
    if (at === goal) stop();
  };
  return {
    /** A dónde tiene que llegar. Con `jump` va derecho: no se ve, o recién se midió. */
    to: (next: number, jump: boolean) => {
      goal = next;
      if (jump) {
        stop();
        at = goal;
        render(at);
      } else if (at !== goal && !running) {
        running = true;
        gsap.ticker.add(step);
      }
    },
    stop,
  };
}

/**
 * Mueve un tramo suelto del hilo (el dibujo es `Strand`): se le da la forma, en píxeles de su
 * caja, y se dibuja hasta donde se le diga, con el rombo en la punta.
 */
export function createStrand(svg: SVGSVGElement) {
  const line = svg.querySelector("path") as SVGPathElement;
  const tip = svg.querySelector("g") as SVGGElement;
  let length = 0;
  // Al girar la tablet o achicar la ventana, el dibujo se esconde un instante antes de que se lo
  // suelte: ahí no hay nada que medir, y el navegador tira error.
  const shown = () => svg.getBoundingClientRect().width > 0;
  return {
    /** Cambia la forma y devuelve cuánto mide de punta a punta. */
    shape: (d: string) => {
      if (!shown()) return length;
      line.setAttribute("d", d);
      length = line.getTotalLength();
      return length;
    },
    /** Lo dibuja hasta `at`, en píxeles de recorrido, y devuelve dónde quedó la punta. `from` es
     *  desde dónde, para cuando el rombo se va guardando el hilo. */
    draw: (at: number, from = 0) => {
      if (!length || !shown()) return;
      line.style.strokeDasharray = `0 ${from} ${at - from} ${length}`;
      const point = line.getPointAtLength(at);
      tip.setAttribute("transform", `translate(${point.x} ${point.y})`);
      svg.toggleAttribute("data-drawn", at > 0);
      return point;
    },
    /** Entero y sin punta: para cuando no hay movimiento. */
    whole: () => {
      line.style.strokeDasharray = "none";
      svg.toggleAttribute("data-drawn", true);
      tip.style.display = "none";
    },
    undo: () => {
      length = 0; // sin forma no se dibuja nada hasta que se la vuelvan a dar
      line.removeAttribute("d");
      line.removeAttribute("style");
      tip.removeAttribute("style");
      tip.removeAttribute("transform");
      svg.removeAttribute("data-drawn");
    },
  };
}
