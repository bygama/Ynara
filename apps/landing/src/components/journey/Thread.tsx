"use client";

import { type ReactNode, useRef } from "react";
import { dive } from "@/lib/dive";
import { createEnding } from "@/lib/ending";
import { ALONE, gsap, registerGsap, ScrollTrigger, useGSAP, WIDE } from "@/lib/motion";
import { createChase, createStrand, gemTint } from "@/lib/strand";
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
/** En cuántos pasos se cuenta el final, en qué parte de su tramo ya terminó, y lo menos que
 *  puede durar, en segundos: por más rápido que se baje, se llega a ver. */
const STEPS = 1000;
const SETTLED = 0.95;
const SHORTEST = 1.8;
/** Cuánto dura en celular, donde corre solo. */
const ALONE_FOR = 3.2;
/** Cuánto baja el enredo, y cuánto hay que seguir bajando para que quede tirante. */
const TALL = 620;
const PULL = 340;

/** A qué altura de la ventana está el medio de algo. */
const midY = (el: Element) => {
  const box = el.getBoundingClientRect();
  return box.top + box.height / 2;
};

/**
 * El hilo. Sale del diamante del celular hecho un enredo, se va poniendo tirante, empuja el agua
 * hasta que se abre y pasa derecho por lo que Ynara recuerda: ahí la punta queda quieta en la ventana, con
 * `position: sticky`. Después se suelta: se va para un costado, vuelve a cruzar la franja de
 * «Tus datos» y sale de la pantalla. El precio y las preguntas tienen cada uno su propio tramo; el
 * del final arma el logo (`createEnding`), y acá se dice cuándo. En celular no hay nada atado al
 * dedo: cada tramo corre solo cuando aparece.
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
      const bead = find<HTMLElement>("[data-thread-end] .deep-knot");
      const closing = find<HTMLElement>(".closing");
      const view = find<HTMLElement>(".closing-view");
      const knots = find<SVGSVGElement>(".thread-tangle");
      const loose = find<SVGSVGElement>(".thread-loose");
      const lead = find<HTMLElement>(".yours .deep-head p");
      const band = find<HTMLElement>(".yours-band");
      const gate = find<HTMLElement>(".yours-band .deep-knot");
      const facts = find<HTMLElement>(".yours-list");
      const paths = scope.querySelectorAll<SVGPathElement>("[data-water]");
      if (!track || !tip || !section || !stage || !frame) return;
      if (!sea || !water || !rings || !told || !card || !last || !end || !closing || !view) return;
      if (!knots || !loose || !lead || !band || !gate || !facts || !bead) return;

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

      // El enredo: dónde empieza y termina, dónde lo sigue el tramo derecho, y cuánto hilo tiene.
      const tangle = createTangle(TALL);
      const tint = gemTint();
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
          knots.style.setProperty("--gem", tint(Math.min(1, share)));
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
      const dye = () => {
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
        dye();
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

      // El final va con el scroll, pero no arranca hasta que el rombo se guardó el hilo.
      const ending = createEnding(closing, last, null);
      let begun = false;
      const finish = createChase(
        (at) => {
          begun = at > 0;
          ending.render(at / STEPS);
        },
        (at) => at,
        STEPS / SHORTEST,
      );
      const close = (calm: boolean) => {
        const gone = -closing.getBoundingClientRect().top;
        const at = gone / (closing.offsetHeight - view.offsetHeight) / SETTLED;
        const ready = begun || end.hasAttribute("data-full");
        finish.to(ready ? STEPS * Math.min(1, Math.max(0, at)) : 0, calm);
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
        dye();
        follow(calm);
        close(calm);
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
        // Las preguntas se frenan cuando entraron enteras, y de ahí sale el último rombo.
        const body = last.getBoundingClientRect();
        const knot = end.getBoundingClientRect();
        const stop = Math.min(0, window.innerHeight - body.height);
        last.style.setProperty("--stop", `${stop}px`);
        ending.measure({
          x: knot.left + knot.width / 2,
          y: stop + midY(end) - body.top,
          side: bead.offsetWidth,
        });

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

      // Con el teclado se puede llegar al botón del final antes de que se haga de día.
      const reveal = (event: FocusEvent) => {
        if (!(event.target as Element).matches(":focus-visible")) return;
        window.scrollTo(0, document.documentElement.scrollHeight);
        finish.to(STEPS, true);
      };

      // Y al revés: si con el teclado se vuelve a las preguntas, se vuelve también a donde se ven.
      const back = (event: FocusEvent) => {
        if (!begun || !(event.target as Element).matches(":focus-visible")) return;
        window.scrollTo(0, window.scrollY + closing.getBoundingClientRect().top);
        finish.to(0, true);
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
        closing.addEventListener("focusin", reveal);
        last.addEventListener("focusin", back);
        const arrived = new MutationObserver(() => close(false));
        arrived.observe(end, { attributeFilter: ["data-full"] });
        return () => {
          closing.removeEventListener("focusin", reveal);
          last.removeEventListener("focusin", back);
          arrived.disconnect();
          gsap.ticker.remove(wave);
          moving = false;
          begun = false;
          for (const chase of [unravel, wander, finish]) chase.stop();
          ending.undo();
          for (const part of [messy, strand]) part.undo();
          for (const svg of [knots, loose]) svg.removeAttribute("style");
          knots.removeAttribute("data-handed");
          band.removeAttribute("data-lit");
          delete scope.dataset.live;
          rings.removeAttribute("data-splash");
          track.removeAttribute("data-out");
          track.removeAttribute("data-under");
          track.removeAttribute("data-gone");
          track.removeAttribute("style");
          last.style.removeProperty("--stop");
        };
      });
      // En celular no hay punta que siga al scroll: cada tramo del hilo se dibuja solo cuando
      // aparece, y el final corre solo de punta a punta, una vez.
      mm.add(ALONE, () => {
        scope.dataset.alone = "";
        const rise = dive(sea, find<SVGSVGElement>(".bridge-line"));
        const finale = createEnding(closing, last, find<HTMLElement>(".closing-lamp"));
        const now = { at: 0 };
        const aim = () => {
          const knot = end.getBoundingClientRect();
          const box = view.getBoundingClientRect();
          finale.measure({
            x: knot.left + knot.width / 2 - box.left,
            y: knot.top + knot.height / 2 - box.top,
            side: bead.offsetWidth,
          });
          finale.render(now.at);
        };
        aim();
        const sizes = new ResizeObserver(aim);
        sizes.observe(view);
        const trip = gsap.to(now, {
          at: 1,
          duration: ALONE_FOR,
          ease: "none",
          paused: true,
          onUpdate: () => finale.render(now.at),
        });
        // Sale cuando el final aparece, pero antes el rombo tiene que haberse guardado el hilo. Si
        // se bajó de un envión y ya quedó arriba, no se lo espera.
        const go = () => {
          const ready = end.hasAttribute("data-full") || end.getBoundingClientRect().bottom < 0;
          if (!closing.hasAttribute("data-lit") || !ready) return;
          arrived.disconnect();
          gone.disconnect();
          aim();
          trip.play();
        };
        const gone = new IntersectionObserver(go);
        gone.observe(end);
        const arrived = new MutationObserver(go);
        for (const el of [closing, end]) {
          arrived.observe(el, { attributeFilter: ["data-lit", "data-full"] });
        }
        // Con el teclado se llega derecho al botón: ahí no se espera a que corra.
        const reveal = (event: FocusEvent) => {
          if (!(event.target as Element).matches(":focus-visible")) return;
          arrived.disconnect();
          gone.disconnect();
          aim();
          trip.progress(1);
        };
        closing.addEventListener("focusin", reveal);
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
        const watchers = [light("-15%", strands), light("-52%", [closing])];
        return () => {
          rise();
          closing.removeEventListener("focusin", reveal);
          arrived.disconnect();
          gone.disconnect();
          sizes.disconnect();
          trip.kill();
          finale.undo();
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
