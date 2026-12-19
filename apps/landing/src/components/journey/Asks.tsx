"use client";

import { useRef } from "react";
import { asks } from "@/content/ynara";
import { DESK, PHONE } from "@/lib/motion";
import { useTouch } from "@/lib/touch";
import { type Run, useStrand } from "@/lib/useStrand";
import { Strand } from "./Strand";
import "./stage.css";
import "./deep.css";
import "./Asks.css";

const between = (from: number, to: number) => (from + Math.random() * (to - from)).toFixed(2);

/** Desparrama las letras de un renglón. Se acomodan por CSS cuando el título llega. */
const scatter = (el: HTMLElement) => {
  const text = el.textContent ?? "";
  const shell = document.createElement("span");
  shell.className = "asks-letters";
  shell.setAttribute("aria-hidden", "true");
  shell.append(
    ...Array.from(text.trimEnd(), (char, i) => {
      const letter = document.createElement("i");
      letter.textContent = char;
      letter.style.setProperty("--x", `${between(-0.5, 0.9)}em`);
      letter.style.setProperty("--y", `${between(-0.35, 0.75)}em`);
      letter.style.setProperty("--turn", `${between(-75, 75)}deg`);
      letter.style.setProperty("--wait", `${i * 24}ms`);
      return letter;
    }),
  );
  el.replaceChildren(shell, " ");
  return () => {
    el.textContent = text;
  };
};

const clamp = (n: number) => Math.min(1, Math.max(0, n));
/** En qué parte del viaje llega la punta. De ahí al final, el rombo se guarda el hilo. */
const ARRIVES = 0.72;

/** El hilo, que llega desde el borde derecho hasta el rombo de abajo. */
const arrive: Run["line"] = (root) => {
  const svg = root.querySelector(".asks-line") as SVGSVGElement;
  const end = root.querySelector(".asks-end") as HTMLElement;
  return {
    shape: () => {
      const all = svg.getBoundingClientRect();
      const knot = end.getBoundingClientRect();
      const x = knot.left + knot.width / 2 - all.left;
      const y = knot.top + knot.height / 2 - all.top;
      const reach = all.width - x;
      return `M${all.width + 30} ${y - reach * 0.07}C${x + reach * 0.62} ${y + reach * 0.075} ${x + reach * 0.3} ${y} ${x} ${y}`;
    },
    pass: (at) => {
      end.toggleAttribute("data-lit", at >= ARRIVES);
      end.toggleAttribute("data-full", at >= 1);
    },
    undo: () => {
      end.removeAttribute("data-lit");
      end.removeAttribute("data-full");
    },
  };
};
const ending = {
  svg: ".asks-line",
  trigger: ".asks-end",
  seconds: 1.3,
  // Al lado de la frase no queda hilo: el rombo se lo guarda.
  span: (at: number) => [clamp((at - 0.3) / 0.7), clamp(at / ARRIVES)] as const,
  line: arrive,
};

/**
 * Las preguntas que quedan sueltas, todas a la vista y sin el hilo, que vuelve recién al final:
 * llega desde el borde hasta el rombo de abajo, que se lo guarda para armar el logo (`Closing`).
 */
export function Asks() {
  const ref = useRef<HTMLElement>(null);

  useTouch(ref, (root) => {
    const undo = [...root.querySelectorAll<HTMLElement>("[data-loose]")].map(scatter);
    return {
      touch: () => {},
      undo: () => {
        for (const back of undo) back();
      },
    };
  });
  useStrand(ref, { ...ending, where: DESK, margin: "-3%" });
  useStrand(ref, { ...ending, where: PHONE, margin: "-14%" });

  return (
    <section
      ref={ref}
      id="preguntas"
      className="asks deep"
      aria-labelledby="asks-title"
      data-wipe-tone="navy"
    >
      <div className="asks-body">
        <div className="deep-head">
          <h2 id="asks-title" className="deep-title" aria-label={asks.title.join(" ")}>
            {asks.title.map((line) => (
              <span key={line} data-touch="" data-loose="">
                {line}{" "}
              </span>
            ))}
          </h2>
          <p>
            {asks.lead}
            {/* Acá termina el hilo, y de acá sale el final. */}
            <span className="asks-end" aria-hidden="true" data-thread-end="">
              <i className="deep-knot" />
            </span>
          </p>
        </div>
        <ul className="asks-list">
          {asks.items.map((item) => (
            <li key={item.question}>
              <h3>{item.question}</h3>
              <p>{item.answer}</p>
            </li>
          ))}
        </ul>
        <Strand className="asks-line" />
      </div>
    </section>
  );
}
