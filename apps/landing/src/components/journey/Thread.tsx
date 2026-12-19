"use client";

import { type ReactNode, useRef } from "react";
import { dive } from "@/lib/dive";
import { ALONE, gsap, registerGsap, ScrollTrigger, useGSAP, WIDE } from "@/lib/motion";
import { createChase, createStrand } from "@/lib/strand";
import { createTangle } from "@/lib/tangle";
import { useKeepPlace } from "@/lib/useKeepPlace";
import { createSurface, outline, SPACING, type Surface } from "@/lib/water";
import { DIAMOND } from "./Screens";
import { Strand } from "./Strand";
import "./stage.css";
import "./Thread.css";

/** Cuánto aguanta el agua antes de abrirse, y cuánta se lleva la punta al salir. */
const LIMIT = 150;
const LIFT = 64;
/** Media punta: toca el agua antes que su centro. */
const TIP = 13;
/** En qué parte del tramo final el rombo ya tapó toda la ventana. */
const OPENED = 0.94;
/** Cuánto baja el enredo, y cuánto hay que seguir bajando para que quede tirante. */
const TALL = 620;
const PULL = 340;

/** A qué altura de la ventana está el medio de algo. */
const midY = (el: Element) => {
  const box = el.getBoundingClientRect();
  return box.top + box.height / 2;
};

/** El rombo de la app, con las puntas redondeadas, para recortar lo que se ve adentro. */
const diamond = (x: number, y: number, reach: number) => {
  const cut = reach * 0.222;
  const round = reach * 0.314;
  const far = reach - cut;
  const turn = `A${round} ${round} 0 0 1`;
  return `path("M${x - cut} ${y - far}${turn} ${x + cut} ${y - far}L${x + far} ${y - cut}${turn} ${x + far} ${y + cut}L${x + cut} ${y + far}${turn} ${x - cut} ${y + far}L${x - far} ${y + cut}${turn} ${x - far} ${y - cut}Z")`;
};

/**
 * El hilo. Sale del diamante del celular hecho un enredo, se va poniendo tirante, empuja el agua
 * hasta que se abre y pasa derecho por lo que Ynara recuerda: ahí la punta queda quieta en la ventana, con
 * `position: sticky`. Después se suelta: se va para un costado, vuelve a cruzar la franja de
 * «Tus datos» y sale de la pantalla. El precio y el final tienen cada uno su propio tramo; acá
 * se abre el último rombo, que se agranda hasta llenar la ventana y deja el final de la
 * página. En celular no hay nada atado al dedo: cada tramo corre solo cuando aparece.
 */
export function Thread({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useKeepPlace();

  useGSAP(
    () => {
      const scope = ref.current;
      if (!scope) return;
      const find = <T extends Element>(css: string) => scope.querySelector<T>(css);
      const track = find<HTMLElement>(".thread-track");
      const tip = find<HTMLElement>(".thread-tip");
      const section = find<HTMLElement>(".screens");
      const stage = find<HTMLElement>(".screens-stage");
      const frame = find<HTMLElement>(".screens-frame");
      const sea = find<HTMLElement>(".recall");
      const water = find<SVGSVGElement>(".recall-water");
      const rings = find<SVGGElement>("[data-rings]");
      const told = find<HTMLElement>(".recall-told");
      const card = find<HTMLElement>(".recall-chat");
      const last = find<HTMLElement>(".asks-body");
      const end = find<HTMLElement>("[data-thread-end]");
      const closing = find<HTMLElement>(".closing");
      const inside = find<HTMLElement>(".closing-stage");
      const knots = find<SVGSVGElement>(".thread-tangle");
      const loose = find<SVGSVGElement>(".thread-loose");
      const lead = find<HTMLElement>(".yours .deep-head p");
      const band = find<HTMLElement>(".yours-band");
      const gate = find<HTMLElement>(".yours-band .deep-knot");
      const facts = find<HTMLElement>(".yours-list");
      const paths = scope.querySelectorAll<SVGPathElement>("[data-water]");
      if (!track || !tip || !section || !stage || !frame) return;
      if (!sea || !water || !rings || !told || !card || !last || !end || !closing || !inside)
        return;
      if (!knots || !loose || !lead || !band || !gate || !facts) return;

      let u = 1;
      let wide = 0;
      let tall = 0;
      let center = 0;
      let axis = 0; // por dónde bajan las curvas cuando van derechas
      let tipAt = 0; // a qué altura de la ventana queda la punta
      let surface: Surface = createSurface(2);
      let press = 0; // lo que la punta está empujando ahora
      let under = false;
      let moving = false;
      let ending = { x: 0, y: 0 }; // dónde queda el último rombo cuando todo se frena

      // El enredo: dónde empieza y termina, dónde lo sigue el tramo derecho, y cuánto hilo tiene.
      const tangle = createTangle(TALL);
      const messy = createStrand(knots);
      let mess = { from: 0, to: 0, join: 0, length: 0 };
      let pulled = -1;
      const unravel = createChase(
        (at) => {
          const { from, to, join, length } = mess;
          const x = axis;
          // Mientras no terminó de salir, la forma es siempre la misma; después se va tensando.
          const tail = Math.max(at, to);
          if (tail !== pulled) {
            const slack = Math.max(0, 1 - (tail - to) / (PULL * u));
            mess.length = messy.shape(
              `M${x} 0V${from}${tangle(slack, x, from, u, (wide - x) / u - 70)}V${tail}`,
            );
            pulled = tail;
          }
          const share = Math.max(0, at - from) / (to - from);
          messy.draw(at < to ? Math.min(at, from) + share * (length - from) : mess.length);
          knots.toggleAttribute("data-handed", at >= join);
          track.toggleAttribute("data-out", at >= join);
        },
        (at, goal) => Math.max(at, 2 * goal - mess.join),
      );

      // El tramo suelto: cuánto hilo va saliendo a cada altura.
      const strand = createStrand(loose);
      let stops: [height: number, length: number][] = [];
      let gateAt = 0;
      const wander = createChase(
        (at) => {
          const next = stops.findIndex(([height]) => height > at);
          const [h0, l0] = stops[next < 0 ? stops.length - 1 : next - 1] ?? [0, 0];
          const [h1, l1] = stops[next] ?? [h0 + 1, l0];
          const out = l0 + (l1 - l0) * Math.max(0, (at - h0) / (h1 - h0));
          strand.draw(out);
          track.toggleAttribute("data-gone", out > 0);
          band.toggleAttribute("data-lit", out >= gateAt);
        },
        (at, goal) => Math.min(at, 2 * goal),
      );

      const draw = () => {
        const d = outline(surface, { wide, tall, u }, center, press, LIMIT);
        for (const path of paths) path.setAttribute("d", d);
      };

      // El hilo cambia de color en la superficie y otra vez sobre la tarjeta, que es clara.
      const tint = () => {
        const at = midY(tip);
        const level = (surface.height[Math.round(center / SPACING)] ?? 0) + press;
        const paper = card.getBoundingClientRect();
        track.style.setProperty("--under", `${at - sea.getBoundingClientRect().top - level * u}px`);
        track.style.setProperty("--over", `${at - paper.top}px`);
        track.style.setProperty("--past", `${at - paper.bottom}px`);
        track.toggleAttribute("data-over", at > paper.top && at < paper.bottom);
      };

      const wave = (_time: number, delta: number) => {
        moving = surface.advance(delta / 1000);
        draw();
        tint();
        if (!moving) gsap.ticker.remove(wave);
      };
      const release = (depth: number, kick: number) => {
        surface.release(center, depth, LIMIT, kick);
        if (moving) return;
        moving = true;
        gsap.ticker.add(wave);
      };

      // Hasta qué altura de su caja tiene que llegar cada tramo suelto.
      const follow = (calm: boolean) => {
        const far = stops.at(-1)?.[0] ?? 0;
        for (const [svg, chase, end] of [
          [knots, unravel, mess.join],
          [loose, wander, far],
        ] as const) {
          const box = svg.getBoundingClientRect();
          const hidden = box.bottom < 0 || box.top > window.innerHeight;
          chase.to(Math.min(end, Math.max(0, tipAt - box.top)), calm || hidden);
        }
      };

      const open = () => {
        const gone = -closing.getBoundingClientRect().top;
        const at = Math.min(1, gone / (closing.offsetHeight - inside.offsetHeight) / OPENED);
        document.documentElement.toggleAttribute("data-opening", at > 0);
        closing.toggleAttribute("data-open", at >= 1);
        const { x, y } = ending;
        const all = Math.max(x, wide - x) + Math.max(y, inside.offsetHeight - y);
        const from = tip.offsetWidth * Math.SQRT1_2;
        const reach = at > 0 ? from + (all * 1.03 - from) * at * at : 0;
        inside.style.clipPath = at < 1 ? diamond(x, y, reach) : "none";
        // Se pone azul enseguida, y las letras aparecen cuando ya hay lugar para leerlas.
        inside.style.setProperty(
          "--blue",
          `${Math.min(100, Math.max(0, (reach - from) / u) * 2)}%`,
        );
        inside.style.setProperty("--seen", `${Math.min(1, Math.max(0, reach / u / 260 - 0.75))}`);
      };

      const sync = (calm = false) => {
        const top = sea.getBoundingClientRect().top;
        const depth = (midY(tip) - top) / u;
        // Si se llegó de un salto y la superficie no está a la vista, pasa sin hacer olas.
        const quiet = calm || top < -LIMIT * u || top > window.innerHeight;
        const before = press;
        press = 0;
        if (!under && depth + TIP > 0) {
          if (depth + TIP < LIMIT && !quiet) press = depth + TIP;
          else {
            under = true;
            if (!quiet) {
              release(LIMIT, 500);
              rings.removeAttribute("data-splash");
              void rings.getBoundingClientRect();
              rings.setAttribute("data-splash", "");
            }
          }
        } else if (under && depth - TIP < 0) {
          if (depth - TIP > -LIFT && !quiet) press = depth - TIP;
          else {
            under = false;
            if (!quiet) release(-LIFT, -420);
          }
        }
        track.toggleAttribute("data-under", under);
        if (press !== before || calm) draw();
        tint();
        follow(calm);
        open();
      };

      // La forma del tramo suelto. Nace abajo de la charla, se va para la derecha por arriba de
      // la bajada, vuelve a la vertical, cruza la franja por su rombo y pasa entre las frases;
      // ahí dobla y sale por el borde izquierdo.
      const bend = () => {
        const page = scope.getBoundingClientRect().top;
        const x = axis;
        const start = card.getBoundingClientRect().bottom - page + 14 * u;
        const back = lead.getBoundingClientRect().top - page - start - 30 * u;
        const turn = facts.getBoundingClientRect().bottom - page - start + 6 * u;
        const gone = turn + 118 * u;
        const far = Math.min(wide - 70 * u, x + 700 * u);
        track.style.height = `${start - Number.parseFloat(track.style.top)}px`;
        loose.style.top = `${start}px`;
        loose.style.height = `${gone + 30 * u}px`;
        const bulge = `M${x} 0C${x} ${back * 0.42} ${far} ${back * 0.04} ${far} ${back * 0.48}C${far} ${back * 0.92} ${x} ${back * 0.5} ${x} ${back}`;
        const curve = strand.shape(bulge);
        const down = curve + turn - back;
        const all = strand.shape(
          `${bulge}V${turn}C${x} ${turn + 92 * u} ${x - 120 * u} ${gone} ${x - 330 * u} ${gone}L${-60 * u} ${gone + 24 * u}`,
        );
        gateAt = curve + midY(gate) - page - start - back;
        stops = [
          [0, 0],
          [back, curve],
          [turn, down],
          [turn + 190 * u, all],
        ];
      };

      const measure = () => {
        const air = Number.parseFloat(getComputedStyle(section).paddingBottom) || 0;
        // Dónde queda el celular cuando se suelta.
        const free = section.offsetTop + section.offsetHeight - air - stage.offsetHeight;
        const from =
          free + frame.offsetTop + frame.offsetHeight / 2 + (DIAMOND * frame.offsetWidth) / 404;
        // Con el estilo y no con `offsetHeight`: antes de salir del celular está escondida.
        const { top, height } = getComputedStyle(tip);
        tipAt = Number.parseFloat(top) + Number.parseFloat(height) / 2;
        // Las preguntas se frenan cuando entraron enteras, y desde ahí se abre el último rombo.
        const body = last.getBoundingClientRect();
        const knot = end.getBoundingClientRect();
        const stop = Math.min(0, window.innerHeight - body.height);
        last.style.setProperty("--stop", `${stop}px`);
        ending = { x: knot.left + knot.width / 2, y: stop + midY(end) - body.top };

        wide = water.clientWidth;
        tall = water.clientHeight;
        u = tall / 820;
        center = (frame.offsetLeft + frame.offsetWidth / 2) / u;
        const count = Math.ceil(wide / u / SPACING) + 1;
        if (surface.height.length !== count) surface = createSurface(count);
        // El tramo derecho es una caja, y el navegador la acomoda al píxel de la pantalla. Las
        // curvas van por ese mismo lugar y con ese mismo grosor: si no, se ve un escaloncito.
        const dots = window.devicePixelRatio || 1;
        const snap = (n: number) => Math.round(n * dots) / dots;
        const rope = Math.max(2.5 * u, 2);
        const side = told.getBoundingClientRect().left - rope / 2;
        const edges = [snap(side), snap(side + rope)] as const;
        axis = (edges[0] + edges[1]) / 2;
        for (const svg of [knots, loose]) {
          svg.style.setProperty("--wide", `${edges[1] - edges[0]}px`);
        }
        // El enredo va del diamante hasta un poco antes del agua, y de ahí sigue el derecho.
        const begin = free + frame.offsetTop + frame.offsetHeight + 36 * u - from;
        const shore = sea.getBoundingClientRect().top - scope.getBoundingClientRect().top;
        mess = { from: begin, to: begin + TALL * u, join: shore - 70 * u - from, length: 0 };
        pulled = -1;
        knots.style.top = `${from}px`;
        knots.style.height = `${mess.join}px`;
        track.style.top = `${from + mess.join}px`;
        bend();
        sync(true);
      };

      // Con el teclado se puede llegar al botón del final antes de que el rombo se abra.
      const reveal = (event: FocusEvent) => {
        if (!(event.target as Element).matches(":focus-visible")) return;
        window.scrollTo(0, document.documentElement.scrollHeight);
      };

      const mm = gsap.matchMedia();
      mm.add(WIDE, () => {
        registerGsap();
        scope.dataset.live = "";
        ScrollTrigger.create({
          trigger: scope,
          start: "top bottom",
          end: "bottom top",
          onRefresh: measure,
          onUpdate: () => sync(),
        });
        inside.addEventListener("focusin", reveal);
        return () => {
          inside.removeEventListener("focusin", reveal);
          gsap.ticker.remove(wave);
          moving = false;
          for (const chase of [unravel, wander]) chase.stop();
          for (const part of [messy, strand]) part.undo();
          for (const svg of [knots, loose]) svg.removeAttribute("style");
          knots.removeAttribute("data-handed");
          band.removeAttribute("data-lit");
          delete scope.dataset.live;
          document.documentElement.removeAttribute("data-opening");
          closing.removeAttribute("data-open");
          inside.removeAttribute("style");
          rings.removeAttribute("data-splash");
          track.removeAttribute("data-out");
          track.removeAttribute("data-under");
          track.removeAttribute("data-gone");
          track.removeAttribute("style");
          last.style.removeProperty("--stop");
        };
      });
      // En celular no hay punta que siga al scroll: cada tramo del hilo se dibuja solo cuando
      // aparece, y el rombo del final se abre igual.
      mm.add(ALONE, () => {
        scope.dataset.alone = "";
        const rise = dive(sea, find<SVGSVGElement>(".bridge-line"));
        // El final se abre desde donde termina el hilo.
        const aim = () => {
          const box = end.getBoundingClientRect();
          closing.style.setProperty("--from", `${box.left + box.width / 2}px`);
        };
        aim();
        window.addEventListener("resize", aim);
        const light = (margin: string, targets: Iterable<Element>) => {
          const watcher = new IntersectionObserver(
            (entries) => {
              for (const { target, isIntersecting } of entries) {
                if (!isIntersecting) continue;
                target.setAttribute("data-lit", "");
                watcher.unobserve(target);
              }
            },
            { rootMargin: `100000px 0px ${margin} 0px` },
          );
          for (const el of targets) watcher.observe(el);
          return watcher;
        };
        const strands = [...scope.querySelectorAll("[data-strand]")];
        const watchers = [light("-15%", strands), light("-30%", [closing])];
        return () => {
          rise();
          window.removeEventListener("resize", aim);
          closing.style.removeProperty("--from");
          for (const watcher of watchers) watcher.disconnect();
          for (const el of [...strands, closing]) el.removeAttribute("data-lit");
          delete scope.dataset.alone;
        };
      });
    },
    { scope: ref },
  );

  return (
    <div ref={ref} className="thread">
      {children}
      <div className="thread-track" aria-hidden="true">
        <div className="thread-line">
          <i />
        </div>
        <div className="thread-tip" />
      </div>
      <Strand className="thread-tangle" />
      <Strand className="thread-loose" />
    </div>
  );
}
