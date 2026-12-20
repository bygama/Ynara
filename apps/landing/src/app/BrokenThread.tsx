"use client";

import Link from "next/link";
import { useRef } from "react";
import { cord, type Limp } from "@/lib/cord";
import { CALM, gsap, useGSAP } from "@/lib/motion";

/** Cómo cae cada mitad. La de la derecha es la misma, dada vuelta, pero más corta. */
const HALVES = [
  { side: "left", limp: { start: 0, droop: 1.7, sway: 0.5, waves: 7, length: 1 } },
  { side: "right", limp: { start: Math.PI, droop: -1.35, sway: 0.55, waves: 5.5, length: 0.8 } },
] as const;

/**
 * El hilo cortado. Cuando entrás se suelta y quedan las dos puntas caídas a los costados del botón;
 * al ir a tocarlo las dos vuelven y se atan ahí. Es un enlace común: no espera a nada para llevarte.
 */
export function BrokenThread({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const root = ref.current;
      const link = root?.querySelector("a");
      if (!root || !link) return;
      const halves = HALVES.map(({ side, limp }) => {
        const line = root.querySelector(`[data-side="${side}"] path`);
        const tip = root.querySelector(`[data-side="${side}"] rect`);
        return { left: side === "left", limp, line, tip };
      });
      const now = { pull: 0 };
      const draw = () => {
        const all = root.getBoundingClientRect();
        const knot = link.getBoundingClientRect();
        const y = knot.top + knot.height / 2 - all.top;
        // Con el teclado el botón lleva un marco: los nudos quedan del lado de afuera.
        const ring = link.matches(":focus-visible") ? 13 : 0;
        for (const { left, limp, line, tip } of halves) {
          const start = left ? -20 : all.width + 20;
          const end = left ? knot.left - all.left - ring : knot.right - all.left + ring;
          // Lo que cae nunca pasa por encima de la frase ni se sale por abajo.
          const length = Math.min(Math.abs(end - start) * 0.92, 700) * limp.length;
          const { d, tip: at } = cord([start, y], [end, y], { ...limp, length } as Limp, now.pull);
          line?.setAttribute("d", d);
          tip?.setAttribute("transform", `translate(${at[0]} ${at[1]}) rotate(45)`);
        }
      };
      const mm = gsap.matchMedia();
      mm.add({ moves: CALM, always: "all" }, (context) => {
        const { moves } = context.conditions ?? {};
        const go = (pull: number, duration: number, ease: string) =>
          gsap.to(now, {
            pull,
            duration: moves ? duration : 0,
            ease,
            overwrite: true,
            onUpdate: draw,
          });
        const tie = () => go(1, 0.7, "back.out(1.6)");
        const drop = () => go(0, 1.5, "elastic.out(1, 0.55)");
        now.pull = moves ? 1 : 0;
        draw();
        if (moves)
          gsap.to(now, {
            pull: 0,
            duration: 1.7,
            delay: 0.55,
            ease: "elastic.out(1, 0.5)",
            onUpdate: draw,
          });
        const sizes = new ResizeObserver(draw);
        sizes.observe(root);
        sizes.observe(link);
        const events = [
          ["pointerenter", tie],
          ["pointerdown", tie],
          ["focus", tie],
          ["pointerleave", drop],
          ["blur", drop],
        ] as const;
        for (const [name, act] of events) link.addEventListener(name, act);
        return () => {
          sizes.disconnect();
          gsap.killTweensOf(now);
          for (const [name, act] of events) link.removeEventListener(name, act);
        };
      });
    },
    { scope: ref },
  );

  return (
    <div ref={ref} className="broken">
      <svg aria-hidden="true">
        {HALVES.map(({ side }) => (
          <g key={side} data-side={side}>
            <path />
            <rect x="-8" y="-8" width="16" height="16" rx="3.5" />
          </g>
        ))}
      </svg>
      <Link href="/">{label}</Link>
    </div>
  );
}
