"use client";

import { useRef } from "react";
import { bridge } from "@/content/ynara";
import { gsap, PHONE } from "@/lib/motion";
import { gemTint } from "@/lib/strand";
import { createTangle } from "@/lib/tangle";
import { useTouch } from "@/lib/touch";
import { useStrand } from "@/lib/useStrand";
import { Strand } from "./Strand";
import "./stage.css";
import "./Bridge.css";

/** Cuánto baja el enredo en celular, en medidas del dibujo, y dónde empieza a caer al agua. */
const TALL = 620;
const SHORE = 128;

/**
 * Lo que va entre las pantallas y la memoria: cómo era antes. Las palabras se llenan a medida
 * que el hilo baja enredado al lado, y se tensa antes del agua (`Thread`). En celular se llenan
 * solas, una atrás de la otra, y el enredo va abajo.
 */
export function Bridge() {
  const ref = useRef<HTMLElement>(null);

  useTouch(ref, (root) => {
    // En compu se prende el renglón que toca la punta, de izquierda a derecha.
    const words = [...root.querySelectorAll<HTMLElement>("span[data-touch]")];
    const room = root.querySelector<HTMLElement>(".bridge-say")?.offsetWidth || 1;
    for (const word of words) {
      word.style.setProperty("--wait", `${Math.round((word.offsetLeft / room) * 420)}ms`);
    }
    return {
      touch: () => {},
      undo: () => {
        for (const word of words) word.style.removeProperty("--wait");
      },
    };
  });

  useStrand(ref, {
    svg: ".bridge-line",
    where: PHONE,
    trigger: ".bridge-line-start",
    margin: "-22%",
    seconds: 1.9,
    line: (root, redraw) => {
      const svg = root.querySelector(".bridge-line") as SVGSVGElement;
      const start = root.querySelector(".bridge-line-start") as HTMLElement;
      const tangle = createTangle(TALL);
      const hold = { slack: 1 };
      const tint = gemTint();
      let pulled = false;
      return {
        shape: () => {
          const all = root.getBoundingClientRect();
          const from = start.getBoundingClientRect();
          const x = from.left - all.left;
          const y = from.top - all.top;
          const end = all.height - SHORE;
          const unit = (end - y) / TALL;
          const room = (all.width - x) / unit - 30;
          return `M${x} ${y}${tangle(hold.slack, x, y, unit, room)}L${x} ${end}`;
        },
        // Cuando terminó de salir, se tira de la punta. Recién tirante cae al agua (`dive`).
        pass: (at) => {
          svg.style.setProperty("--gem", tint(at));
          if (at < 1 || pulled) return;
          pulled = true;
          gsap.to(hold, {
            slack: 0,
            duration: 1.1,
            ease: "power2.inOut",
            onUpdate: redraw,
            onComplete: () => svg.setAttribute("data-taut", ""),
          });
        },
        undo: () => {
          gsap.killTweensOf(hold);
          svg.style.removeProperty("--gem");
          svg.removeAttribute("data-taut");
        },
      };
    },
  });

  let count = 0;
  return (
    <section ref={ref} className="bridge" data-wipe-tone="stone">
      <div className="bridge-say" data-touch="" data-strand="">
        {bridge.text.map((line) => (
          <p key={line}>
            {line.split(" ").map((word) => (
              <span
                key={`${count}-${word}`}
                data-touch=""
                style={{ "--i": count++ } as React.CSSProperties}
              >
                {word}{" "}
              </span>
            ))}
          </p>
        ))}
        <i className="bridge-line-start" />
      </div>
      <Strand className="bridge-line" />
    </section>
  );
}
