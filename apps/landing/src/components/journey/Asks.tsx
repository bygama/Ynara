"use client";

import { useRef } from "react";
import { asks } from "@/content/ynara";
import { DESK, PHONE } from "@/lib/motion";
import { useTouch } from "@/lib/touch";
import { type Run, useStrand } from "@/lib/useStrand";
import { AskChat } from "./AskChat";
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

/** El hilo, que entra por el borde derecho y baja hasta el rombo del campo. */
const arrive: Run["line"] = (root) => {
  const svg = root.querySelector(".asks-line") as SVGSVGElement;
  const end = root.querySelector(".asks-end") as HTMLElement;
  return {
    shape: () => {
      const all = svg.getBoundingClientRect();
      const knot = end.getBoundingClientRect();
      const x = knot.left + knot.width / 2 - all.left;
      const y = knot.top + knot.height / 2 - all.top;
      const reach = all.width + 30 - x;
      const drop = Math.max(110, reach * 0.62);
      return `M${x + reach} ${y - drop}C${x + reach * 0.72} ${y + drop * 0.35} ${x + reach * 0.42} ${y} ${x} ${y}`;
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
  // Al lado del campo no queda hilo: el rombo se lo guarda.
  span: (at: number) => [clamp((at - 0.3) / 0.7), clamp(at / ARRIVES)] as const,
  line: arrive,
};

/**
 * Las preguntas, en una charla con Ynara (`AskChat`). Abajo, el campo para seguir preguntando, que
 * abre la app. El hilo vuelve ahí: llega desde el borde hasta su rombo, que se lo guarda para armar
 * el logo (`Closing`).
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
        <h2 id="asks-title" className="deep-title" aria-label={asks.title.join(" ")}>
          {asks.title.map((line) => (
            <span key={line} data-touch="" data-loose="">
              {line}{" "}
            </span>
          ))}
        </h2>
        <AskChat />
        <a className="asks-field" href={asks.more.href}>
          {asks.more.label}
          {/* Acá termina el hilo, y de acá sale el final. */}
          <span className="asks-end" aria-hidden="true" data-thread-end="">
            <i className="deep-knot" />
          </span>
        </a>
        <Strand className="asks-line" />
      </div>
    </section>
  );
}
