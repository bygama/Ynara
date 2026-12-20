"use client";

import { MotionPathPlugin } from "gsap/MotionPathPlugin";
import { useRef } from "react";
import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { useSlideActive } from "@/components/deck/deck-context";
import { Slide } from "@/components/deck/Slide";
import { d02 } from "@/content/deck";
import {
  EASE,
  EASE_INOUT,
  gsap,
  reducedMotion,
  registerGsap,
  SplitText,
  useGSAP,
} from "@/lib/motion";
import "./Slide02.css";

/**
 * Presentarnos — qué es Ynara, contado con movimiento. Mundo oscuro, registro
 * calma. Arriba, la definición como titular; abajo, el DIAGRAMA: tres pilares
 * (Productividad · Memoria · Bienestar), cada uno en el color de su modo, cuyas
 * corrientes confluyen en la síntesis —"te aconseja"— en la cápsula violeta.
 *
 * La entrada narra el copy: las tres cosas llegan SUELTAS (corridas, giradas) y
 * encajan en una sola fila → una sola app; después baja una luz por cada
 * corriente y, cuando las tres se encuentran, la síntesis se enciende.
 */
// La definición se parte en los dos puntos: titular ("Tu asistente personal con
// memoria.") + bajada ("Una sola app para…"). Mismas palabras que d02.lead.
const colon = d02.lead.indexOf(": ");
const headline = colon > -1 ? `${d02.lead.slice(0, colon)}.` : d02.lead;
const rest = colon > -1 ? d02.lead.slice(colon + 2) : "";
const subline = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : "";

// La síntesis se parte en la coma: arranque arriba, remate abajo.
const sep = d02.intersection.indexOf(", ");
const introPart = sep > -1 ? d02.intersection.slice(0, sep + 1) : "";
const keyPart = sep > -1 ? d02.intersection.slice(sep + 2) : d02.intersection;

// Color de cada pilar = el de su modo (aclarado para el mundo oscuro).
const TONES = ["productividad", "memoria", "bienestar"] as const;
const STREAMS = [
  "M100 0 C100 48 300 32 300 80",
  "M300 0 L300 80",
  "M500 0 C500 48 300 32 300 80",
] as const;
// Dónde arranca cada pilar "suelto" antes de encajar en la fila.
const LOOSE = [
  { xPercent: -14, y: 70, rotate: -7 },
  { xPercent: 4, y: -40, rotate: 5 },
  { xPercent: 16, y: 90, rotate: -4 },
] as const;

if (typeof window !== "undefined") gsap.registerPlugin(MotionPathPlugin);

export function Slide02({ index }: { index: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const isActive = useSlideActive(index);

  useGSAP(
    () => {
      const root = ref.current;
      if (!root || !isActive || reducedMotion()) return;
      registerGsap();
      const q = gsap.utils.selector(root);
      const eyebrow = q(".s02__eyebrow");
      const title = root.querySelector<HTMLElement>(".s02__headline");
      const sub = q(".s02__subline");
      const pillars = q(".s02__pillar");
      const mask = q(".s02__confluence");
      const streams = q(".s02__streams");
      const sparks = q(".s02__spark");
      const paths = Array.from(root.querySelectorAll<SVGPathElement>(".s02__streams path"));
      const pill = q(".s02__intersection");
      const flare = q(".s02__flare");
      const diamond = q(".s02__intersection-diamond");
      // El titular sube palabra por palabra desde detrás de su línea (máscara).
      const split = title ? SplitText.create(title, { type: "lines,words", mask: "lines" }) : null;
      const words = split?.words ?? [];
      const moving = [...pillars, ...mask, ...streams, ...sparks, ...pill, ...flare];

      gsap.set(moving, { willChange: "transform, opacity" });
      const tl = gsap.timeline({
        delay: 0.1,
        defaults: { ease: EASE },
        onComplete: () => {
          gsap.set(moving, { clearProps: "willChange" });
        },
      });
      tl.from(eyebrow, { opacity: 0, duration: 0.5 })
        .from(words, { yPercent: 110, duration: 0.8, stagger: 0.045 }, 0.1)
        .from(sub, { opacity: 0, y: 14, duration: 0.6 }, 0.5);
      // Sueltas → una sola fila: cada pilar llega corrido y girado, y encaja.
      pillars.forEach((pillar, i) => {
        tl.from(
          pillar,
          { ...LOOSE[i], opacity: 0, scale: 0.94, duration: 1.1, ease: "back.out(1.5)" },
          0.75 + i * 0.09,
        );
      });
      // Máscara por transform: el contenedor baja desde -100% y su interior sube
      // lo mismo → las corrientes aparecen de arriba hacia abajo.
      tl.from(mask, { yPercent: -100, duration: 0.55, ease: EASE_INOUT }, 1.75)
        .from(streams, { yPercent: 100, duration: 0.55, ease: EASE_INOUT }, 1.75)
        .from(pill, { opacity: 0, y: 16, scale: 0.96, duration: 0.6 }, 2.0);
      // La luz: un punto por corriente, del pilar a la síntesis.
      sparks.forEach((spark, i) => {
        const path = paths[i];
        if (!path) return;
        tl.fromTo(
          spark,
          { opacity: 0 },
          {
            opacity: 1,
            duration: 0.85,
            ease: "power1.inOut",
            motionPath: { path, align: path, alignOrigin: [0.5, 0.5] },
          },
          2.25 + i * 0.05,
        );
      });
      // La llegada: se apagan las luces, destello detrás de la cápsula, la cápsula
      // late una vez y el diamante da media vuelta.
      tl.to(sparks, { opacity: 0, scale: 0.6, duration: 0.25 }, 3.15)
        .fromTo(flare, { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1.08, duration: 0.35 }, 3.1)
        .to(flare, { opacity: 0.55, scale: 1, duration: 0.9, ease: EASE_INOUT }, 3.45)
        .fromTo(pill, { scale: 1 }, { scale: 1.03, duration: 0.18, yoyo: true, repeat: 1 }, 3.1)
        .fromTo(diamond, { rotate: 45 }, { rotate: 225, duration: 0.8 }, 3.1);
    },
    { scope: ref, dependencies: [isActive], revertOnUpdate: true },
  );

  return (
    <Slide index={index} contentClassName="s02">
      <div className="s02__stage" ref={ref}>
        <header className="s02__head">
          <div className="s02__eyebrow">
            <DeckEyebrow className="s02__rotulo">{d02.eyebrow}</DeckEyebrow>
          </div>
          <p className="s02__headline">{headline}</p>
          {subline && <p className="s02__subline">{subline}</p>}
        </header>

        <div className="s02__diagram">
          <ul className="s02__pillars" aria-label="Los tres pilares de Ynara">
            {d02.pillars.map((pillar, i) => (
              <li className="s02__pillar" data-tone={TONES[i]} key={pillar.title}>
                <span className="s02__pillar-num" aria-hidden>
                  {`0${i + 1}`}
                </span>
                <h2 className="s02__pillar-title">{pillar.title}</h2>
                <p className="s02__pillar-line">{pillar.line}</p>
              </li>
            ))}
          </ul>

          {/* Las tres corrientes bajan desde el centro de cada pilar y se cruzan en
              la síntesis; por cada una viaja una luz en la entrada. */}
          <div className="s02__flow" aria-hidden>
            <div className="s02__confluence">
              <svg
                className="s02__streams"
                viewBox="0 0 600 80"
                preserveAspectRatio="none"
                focusable="false"
                role="presentation"
                aria-hidden="true"
              >
                {STREAMS.map((d, i) => (
                  <path d={d} data-tone={TONES[i]} key={d} />
                ))}
              </svg>
            </div>
            {/* Fuera de la máscara: la luz no se recorta en los bordes. */}
            {TONES.map((tone) => (
              <span className="s02__spark" data-tone={tone} key={tone} />
            ))}
          </div>

          <div className="s02__synthesis">
            <p className="s02__intersection">
              <span className="s02__flare" aria-hidden />
              <span className="s02__intersection-diamond" aria-hidden />
              <span className="s02__intersection-text">
                {introPart && <span className="s02__intersection-intro">{introPart}</span>}
                <span className="s02__intersection-key">{keyPart}</span>
              </span>
            </p>
          </div>
        </div>
      </div>
    </Slide>
  );
}
