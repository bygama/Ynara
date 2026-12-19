"use client";

import { useRef } from "react";
import { price } from "@/content/ynara";
import { DESK, gsap, PHONE } from "@/lib/motion";
import { useTouch } from "@/lib/touch";
import { type Run, useStrand } from "@/lib/useStrand";
import { Strand } from "./Strand";
import "./stage.css";
import "./deep.css";
import "./Price.css";

/** Dónde está algo adentro de la sección, sin contar lo que se esté moviendo. */
const spot = (el: HTMLElement, root: HTMLElement) => {
  let x = 0;
  let y = 0;
  for (let at: HTMLElement | null = el; at && at !== root; at = at.offsetParent as HTMLElement) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y };
};

/**
 * El hilo acostado, de un borde al otro de la pantalla, como una soga. A medida que pasa van
 * quedando colgadas las etiquetas (`hooks`), que con el peso lo bajan. `from` es por qué borde
 * entra.
 */
const rope =
  (svgCss: string, hooks: string, from: "left" | "right"): Run["line"] =>
  (root, redraw) => {
    const svg = root.querySelector(svgCss) as SVGSVGElement;
    const tags = [...root.querySelectorAll<HTMLElement>(hooks)].map((el) => ({
      el,
      weight: root.hasAttribute("data-moves") ? 0 : 1,
      x: 0,
    }));
    const shape = () => {
      const top = svg.getBoundingClientRect().top - root.getBoundingClientRect().top;
      const wide = svg.clientWidth;
      // De dónde cuelga cada una cuando ya bajó, y por dónde pasaría el hilo sin el peso.
      const low = tags.map((tag) => {
        const { x, y } = spot(tag.el, root);
        tag.x = x + tag.el.offsetWidth / 2;
        return y - top;
      });
      const start = (low[0] ?? 0) * 0.6;
      const end = (low.at(-1) ?? 0) * 0.66;
      const points = tags.map((tag, i) => {
        const flat = start + ((end - start) * tag.x) / wide;
        const y = flat + ((low[i] ?? 0) - flat) * tag.weight;
        tag.el.style.setProperty("--lift", `${y - (low[i] ?? 0)}px`);
        return `${tag.x} ${y}`;
      });
      const all = [`-30 ${start}`, ...points, `${wide + 30} ${end}`];
      return `M${(from === "left" ? all : all.reverse()).join("L")}`;
    };
    return {
      shape,
      pass: (_at, tip) => {
        for (const tag of tags) {
          const hung = from === "left" ? tip.x >= tag.x : tip.x <= tag.x;
          if (tag.el.hasAttribute("data-hung") === hung) continue;
          tag.el.toggleAttribute("data-hung", hung);
          gsap.to(tag, {
            weight: hung ? 1 : 0,
            duration: hung ? 0.9 : 0.3,
            ease: "power2.out",
            overwrite: true,
            onUpdate: redraw,
          });
        }
      },
      undo: () => {
        for (const tag of tags) {
          gsap.killTweensOf(tag);
          tag.el.removeAttribute("data-hung");
          tag.el.style.removeProperty("--lift");
        }
      },
    };
  };

/** Cuánto sale: las dos etiquetas, colgadas del hilo. En celular cada una tiene el suyo. */
export function Price() {
  const ref = useRef<HTMLElement>(null);
  useTouch(ref);
  useStrand(ref, {
    svg: ".price-line",
    where: DESK,
    trigger: ".price-rack",
    margin: "-40%",
    seconds: 1.35,
    line: rope(".price-line", ".price-hook", "left"),
  });
  // Cada una entra por donde se fue la anterior: el hilo va y vuelve.
  useStrand(ref, {
    svg: '[data-plan="free"] .price-rope',
    where: PHONE,
    trigger: '[data-plan="free"]',
    margin: "-32%",
    seconds: 1.1,
    line: rope('[data-plan="free"] .price-rope', '[data-plan="free"] .price-hook', "right"),
  });
  useStrand(ref, {
    svg: '[data-plan="more"] .price-rope',
    where: PHONE,
    trigger: '[data-plan="more"]',
    margin: "-32%",
    seconds: 1.1,
    line: rope('[data-plan="more"] .price-rope', '[data-plan="more"] .price-hook', "left"),
  });

  return (
    <section
      ref={ref}
      id="precio"
      className="price deep"
      aria-labelledby="price-title"
      data-wipe-tone="navy"
    >
      <div className="deep-head">
        <h2 id="price-title" className="deep-title">
          {price.title.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </h2>
        <p>{price.lead}</p>
      </div>
      <Strand className="price-line" />
      <div className="price-rack">
        {price.plans.map((plan) => (
          <div key={plan.name} className="price-plan" data-plan={plan.id}>
            <Strand className="price-rope" />
            <div className="price-hook">
              <div className="price-hang">
                <div className="price-tag">
                  <i className="price-hole" />
                  <h3>{plan.name}</h3>
                  <p className="price-amount">
                    <b>{plan.amount}</b> <span>{plan.period}</span>
                  </p>
                  <ul>
                    {plan.features.map((feature) => (
                      <li key={feature}>{feature}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
