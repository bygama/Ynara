"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { asks } from "@/content/ynara";
import { CALM, DESK, gsap, refreshTriggers, useGSAP } from "@/lib/motion";
import "./AskChat.css";

/** Cuánto baja la barra, con su aire: lo que queda más arriba no se lee. */
const BAR = 118;

/**
 * Las preguntas, hechas en una charla: tocás una, se va hasta la charla y Ynara te contesta. La
 * primera sale sola, así se entiende cómo es. En compu quedan a la vista las dos últimas; en
 * celular, la última. Nunca cambia el alto de la página. Hasta que carga, sin movimiento o al
 * imprimir, la charla está entera.
 */
export function AskChat() {
  const ref = useRef<HTMLDivElement>(null);
  // Las que ya se hicieron, en orden. `null` es antes de que se mueva nada: están todas.
  const [said, setSaid] = useState<readonly number[] | null>(null);
  const talk = useRef<readonly number[]>([]);

  /** Hace una pregunta. Si ya estaba en la charla, vuelve abajo de todo. */
  const say = (i: number) => {
    const root = ref.current;
    const chip = root?.querySelectorAll<HTMLElement>(".ask-chips button")[i];
    if (!root || !chip || talk.current.at(-1) === i) return;
    const rows = [...root.querySelectorAll<HTMLElement>("li[data-row]")];
    const seen = rows.filter((row) => row.dataset.place && row.dataset.row !== `${i}`);
    const before = seen.map((row) => row.getBoundingClientRect().top);
    const from = chip.getBoundingClientRect();
    talk.current = [...talk.current.filter((n) => n !== i), i];
    flushSync(() => setSaid(talk.current));

    gsap.killTweensOf(rows);
    gsap.set(rows, { y: 0 });
    for (const [n, row] of seen.entries()) {
      const y = (before[n] ?? 0) - row.getBoundingClientRect().top;
      if (y) gsap.fromTo(row, { y }, { y: 0, duration: 0.6, ease: "power3.out" });
    }
    const bubble = rows.find((row) => row.dataset.row === `${i}`)?.querySelector("h3");
    if (!bubble) return;
    gsap.killTweensOf(bubble);
    gsap.set(bubble, { x: 0, y: 0 });
    const to = bubble.getBoundingClientRect();
    // Primero sale para el costado y después sube: así no pasa por encima del título.
    gsap.fromTo(
      bubble,
      { x: from.left - to.left },
      { x: 0, duration: 0.6, ease: "power3.out", overwrite: "auto" },
    );
    gsap.fromTo(
      bubble,
      { y: from.top - to.top },
      { y: 0, duration: 0.6, ease: "power2.inOut", overwrite: "auto" },
    );
  };

  const choose = (i: number) => {
    say(i);
    // En celular la charla está arriba de las preguntas: si ya pasó, se vuelve a ella.
    const top = ref.current?.querySelector(".ask-log")?.getBoundingClientRect().top ?? BAR;
    if (top >= BAR || window.matchMedia(DESK).matches) return;
    const y = window.scrollY + top - BAR;
    if (window.__lenis) window.__lenis.scrollTo(y);
    else window.scrollTo({ top: y, behavior: "smooth" });
  };

  useGSAP(
    () => {
      const root = ref.current;
      if (!root) return;
      const mm = gsap.matchMedia();
      mm.add(CALM, () => {
        talk.current = [];
        setSaid([]);
        // Al pasar de la charla entera a las preguntas, la página cambia de alto.
        const settle = requestAnimationFrame(refreshTriggers);
        let wait: gsap.core.Tween | undefined;
        const arrives = new IntersectionObserver(
          ([entry]) => {
            if (!entry || entry.boundingClientRect.top > (entry.rootBounds?.bottom ?? 0)) return;
            arrives.disconnect();
            wait = gsap.delayedCall(0.5, () => {
              if (!talk.current.length) say(0);
            });
          },
          { rootMargin: "100000px 0px -42% 0px", threshold: [0, 1] },
        );
        arrives.observe(root.querySelector(".ask-log") ?? root);
        return () => {
          cancelAnimationFrame(settle);
          arrives.disconnect();
          wait?.kill();
          const moved = root.querySelectorAll("li, h3");
          gsap.killTweensOf(moved);
          gsap.set(moved, { clearProps: "transform" });
          talk.current = [];
          setSaid(null);
        };
      });
    },
    { scope: ref },
  );

  const all = asks.items.map((_, i) => i);
  const order = said ? [...said, ...all.filter((i) => !said.includes(i))] : all;

  return (
    <div ref={ref} className="ask" data-moves={said ? "" : undefined}>
      <div className="ask-log" aria-live={said ? "polite" : undefined}>
        <ul>
          {order.map((i, n) => {
            const item = asks.items[i];
            if (!item) return null;
            // 0 es la última, 1 la de antes, y así.
            const place = said && n < said.length ? said.length - 1 - n : undefined;
            return (
              <li key={item.question} data-row={i} data-place={place}>
                <h3>{item.question}</h3>
                <p>
                  <i aria-hidden="true" />
                  <span>{item.answer}</span>
                </p>
              </li>
            );
          })}
        </ul>
      </div>
      {said && (
        <ul className="ask-chips">
          {asks.items.map((item, i) => (
            <li key={item.question}>
              <button
                type="button"
                data-said={said.includes(i) ? "" : undefined}
                aria-current={said.at(-1) === i || undefined}
                onClick={() => choose(i)}
              >
                {item.question}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
