import { gsap } from "@/lib/motion";
import { createSurface, outline, SPACING } from "@/lib/water";

/** Cuánto aguanta el agua antes de abrirse. */
const LIMIT = 150;
/** Media punta: toca el agua antes que su centro. */
const TIP = 13;

/**
 * El hilo entrando al agua en celular, donde corre solo: cuando la superficie aparece en la
 * ventana la punta cae, empuja el agua hasta que se abre y sigue por adentro. Pasa una vez. Si
 * arriba se está viendo el enredo (`coil`), espera a que termine de tensarse. Devuelve cómo
 * deshacerlo.
 */
export function dive(sea: HTMLElement, coil: SVGElement | null) {
  const water = sea.querySelector<SVGSVGElement>(".recall-water");
  const rings = sea.querySelector<SVGGElement>("[data-rings]");
  const drop = sea.querySelector<HTMLElement>(".recall-drop");
  const paths = sea.querySelectorAll<SVGPathElement>("[data-water]");
  if (!water || !rings || !drop) return () => {};

  const box = { wide: 0, tall: water.clientHeight, u: water.clientHeight / 820 };
  const above = -drop.offsetTop; // lo que cae antes de tocar el agua
  let center = 0;
  let surface = createSurface(2);
  const fall = { at: 0 };
  let press = 0;
  let under = false;

  const draw = () => {
    const d = outline(surface, box, center, press, LIMIT);
    for (const path of paths) path.setAttribute("d", d);
    const level = (surface.height[Math.round(center / SPACING)] ?? 0) + press;
    drop.style.setProperty("--fall", `${fall.at}px`);
    drop.style.setProperty("--level", `${above + level * box.u}px`);
  };

  // El alto es siempre el mismo. Lo que cambia al acostar el teléfono es el ancho.
  const measure = () => {
    if (water.clientWidth === box.wide) return;
    box.wide = water.clientWidth;
    center = drop.offsetLeft / box.u;
    surface = createSurface(Math.ceil(box.wide / box.u / SPACING) + 1);
    draw();
  };

  const steps = gsap
    .timeline({ paused: true })
    .to(fall, { at: above, duration: 0.5, ease: "power2.in" })
    .to(fall, { at: above + (LIMIT - TIP + 1) * box.u, duration: 0.85, ease: "power2.out" })
    .to(fall, { at: drop.offsetHeight, duration: 0.8, ease: "power2.out" });

  const frame = (_time: number, delta: number) => {
    const depth = (fall.at - above) / box.u + TIP;
    if (!under && depth >= LIMIT) {
      under = true;
      surface.release(center, LIMIT, LIMIT, 500);
      rings.setAttribute("data-splash", "");
      drop.setAttribute("data-under", "");
    }
    press = under ? 0 : Math.max(0, depth);
    const moving = surface.advance(delta / 1000);
    draw();
    if (under && !moving && !steps.isActive()) gsap.ticker.remove(frame);
  };

  const fallNow = () => {
    waiting.disconnect();
    // Ahora la punta es esta, y la del enredo ya no va más.
    drop.setAttribute("data-falling", "");
    coil?.setAttribute("data-handed", "");
    steps.play();
    gsap.ticker.add(frame);
  };
  const waiting = new MutationObserver(fallNow);
  const watcher = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      watcher.disconnect();
      if (entry.boundingClientRect.bottom > 0) {
        const seen = coil && coil.getBoundingClientRect().bottom > window.innerHeight * 0.2;
        if (seen && !coil.hasAttribute("data-taut")) {
          waiting.observe(coil, { attributeFilter: ["data-taut"] });
        } else fallNow();
        return;
      }
      // Se llegó de un salto a más abajo: queda como si ya hubiera pasado.
      under = true;
      fall.at = drop.offsetHeight;
      drop.setAttribute("data-under", "");
      drop.setAttribute("data-falling", "");
      coil?.setAttribute("data-handed", "");
      draw();
    },
    { rootMargin: "100000px 0px -34% 0px" },
  );
  measure();
  watcher.observe(drop);
  window.addEventListener("resize", measure);

  return () => {
    watcher.disconnect();
    waiting.disconnect();
    coil?.removeAttribute("data-handed");
    window.removeEventListener("resize", measure);
    steps.kill();
    gsap.ticker.remove(frame);
    rings.removeAttribute("data-splash");
    drop.removeAttribute("data-under");
    drop.removeAttribute("data-falling");
    drop.removeAttribute("style");
  };
}
