"use client";

import { useRef } from "react";
import { yours } from "@/content/ynara";
import { cipher, coded } from "@/lib/cipher";
import { PHONE } from "@/lib/motion";
import { useTouch } from "@/lib/touch";
import { useStrand } from "@/lib/useStrand";
import { Strand } from "./Strand";
import "./stage.css";
import "./deep.css";
import "./Yours.css";

/** La franja: cuántas medidas del dibujo avanza por segundo, y cuántas mide de alto. */
const SPEED = 150;
const TALL = 160;

// Lo que pasa por la franja, dos veces seguidas: así da la vuelta sin que se note el corte.
const SAID = [...yours.band.said, ...yours.band.said].map((text, i) => {
  const told = `«${text}»`;
  return { key: i, told, kept: coded(told, (i % yours.band.said.length) + 1) };
});

/**
 * Le da a la franja su paso, el mismo en cualquier pantalla, y la frena mientras no se ve.
 * Devuelve cómo dejar todo como estaba.
 */
function runBand(band: HTMLElement) {
  const track = band.querySelector<HTMLElement>(".yours-track");
  // el cartelito de la derecha arranca justo donde sale lo cifrado
  const out = band.querySelector<HTMLElement>('.yours-tag[data-side="kept"]');
  if (!track || !out) return () => {};
  const measure = () => {
    const speed = (band.clientHeight / TALL) * SPEED;
    if (!speed) return;
    band.style.setProperty("--loop", `${track.scrollWidth / 2 / speed}s`);
    // Lo que tarda algo en ir del hilo al borde: a ese paso aparece lo cifrado, como si
    // saliera del hilo.
    band.style.setProperty("--wipe", `${(band.clientWidth - out.offsetLeft) / speed}s`);
  };
  const sizes = new ResizeObserver(measure);
  sizes.observe(band);
  sizes.observe(track);
  const seen = new IntersectionObserver(([entry]) => {
    band.toggleAttribute("data-seen", entry?.isIntersecting ?? false);
  });
  seen.observe(band);
  return () => {
    sizes.disconnect();
    seen.disconnect();
    band.removeAttribute("data-seen");
    band.style.removeProperty("--loop");
    band.style.removeProperty("--wipe");
  };
}

/**
 * Qué hace Ynara con lo que le contás. De un lado del hilo estás vos y del otro Ynara: lo que
 * le contás pasa en letras grandes por la franja y sale cifrado del otro lado. Las seis frases
 * quedan abajo, a la vista. En compu el hilo lo trae `Thread`, con el scroll; en celular viene
 * solo desde el margen, cruza la franja por el medio y se va.
 */
export function Yours() {
  const ref = useRef<HTMLElement>(null);

  useTouch(ref, (root, wide) => {
    const title = [...root.querySelectorAll<HTMLElement>("h2 [data-line]")].map((el) =>
      cipher(el, wide ? "end" : "start"),
    );
    const band = root.querySelector<HTMLElement>(".yours-band");
    const stopBand = band ? runBand(band) : null;
    return {
      touch: (_el, lit) => {
        for (const line of title) lit ? line.open() : line.close();
      },
      undo: () => {
        stopBand?.();
        for (const line of title) line.undo();
      },
    };
  });
  useStrand(ref, {
    svg: ".yours-line",
    where: PHONE,
    trigger: ".yours-band",
    margin: "-18%",
    seconds: 1.9,
    line: (root) => {
      const lead = root.querySelector(".deep-head p") as HTMLElement;
      const band = root.querySelector(".yours-band") as HTMLElement;
      const knot = band.querySelector(".deep-knot") as HTMLElement;
      return {
        shape: () => {
          const all = root.getBoundingClientRect();
          const from = lead.getBoundingClientRect();
          const strip = band.getBoundingClientRect();
          const x = from.left - all.left + 8;
          const y = from.bottom - all.top + 20;
          const middle = all.width / 2;
          const top = strip.top - all.top;
          const drop = top - y;
          const out = strip.bottom - all.top + 34;
          return `M${x} ${y}C${x} ${y + drop * 0.75} ${middle} ${y + drop * 0.2} ${middle} ${top}V${out}C${middle} ${out + 44} ${middle + 44} ${out + 52} ${middle + 110} ${out + 54}L${all.width + 24} ${out + 62}`;
        },
        pass: (_at, tip) => {
          const gate = knot.getBoundingClientRect();
          const reached = tip.y >= gate.top + gate.height / 2 - root.getBoundingClientRect().top;
          band.toggleAttribute("data-lit", reached);
        },
        undo: () => band.removeAttribute("data-lit"),
      };
    },
  });

  return (
    <section
      ref={ref}
      id="tus-datos"
      className="yours deep"
      aria-labelledby="yours-title"
      data-wipe-tone="navy"
    >
      <div className="deep-head deep-row" data-strand="">
        <h2
          id="yours-title"
          className="deep-title"
          aria-label={yours.title.join(" ")}
          data-touch=""
        >
          {yours.title.map((line) => (
            <span key={line} data-line="">
              {line}{" "}
            </span>
          ))}
        </h2>
        <p>{yours.lead}</p>
      </div>
      <Strand className="yours-line" />
      {/* Es un dibujo de lo que dicen las frases de abajo: no hace falta leerlo en voz alta. */}
      <div className="yours-band" aria-hidden="true">
        {(["told", "kept"] as const).map((side) => (
          <div key={side} className="yours-pass" data-side={side}>
            <div className="yours-track">
              {SAID.map(({ key, told, kept }) => (
                <span key={key} className="yours-said">
                  <span data-told="">{told}</span>
                  <span data-kept="">{kept}</span>
                </span>
              ))}
            </div>
          </div>
        ))}
        <p className="yours-tag" data-side="told">
          {yours.band.told}
        </p>
        <p className="yours-tag" data-side="kept">
          {yours.band.kept}
        </p>
        {/* Por acá cruza. La franja se prende cuando lo toca el hilo. */}
        <i className="deep-knot" />
      </div>
      <ul className="yours-list">
        {yours.items.map((item) => (
          <li key={item.name}>
            <h3>{item.name}</h3>
            <p>{item.text}</p>
          </li>
        ))}
      </ul>
      <p className="yours-policy">
        {yours.policy.text} <a href={yours.policy.href}>{yours.policy.label}</a>.
      </p>
    </section>
  );
}
