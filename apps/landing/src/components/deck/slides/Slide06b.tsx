"use client";

import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { useSlideActive } from "@/components/deck/deck-context";
import { DeckLivingField } from "@/components/deck/living-field/DeckLivingField";
import { Slide } from "@/components/deck/Slide";
import { d06b } from "@/content/deck";
import "./Slide06b.css";

/**
 * L06b · Desarrollo de la marca — TIPOGRAFÍA Y COLOR, como una página de manual
 * de marca. Mundo marfil, registro NODOS, sobre el campo vivo. Estática.
 * Arriba, el espécimen de cada familia (un «Aa» enorme en la letra real y su
 * alfabeto). Abajo, la paleta como una sola franja de bandas, de la noche a la
 * luz, con el ancho de cada color según su peso en la marca.
 */
// Orden de la franja (oscuro → claro) y peso de cada color en la marca.
const BAND_ORDER = ["Noche", "Índigo", "Azul", "Azul violáceo", "Violeta", "Marfil"] as const;
const WEIGHT: Record<string, number> = {
  Noche: 2.2,
  Índigo: 1,
  Azul: 1.7,
  "Azul violáceo": 1,
  Violeta: 0.9,
  Marfil: 2,
};
const bands = BAND_ORDER.map((n) => d06b.palette.find((c) => c.name === n)).filter(
  (c): c is (typeof d06b.palette)[number] => c !== undefined,
);

export function Slide06b({ index }: { index: number }) {
  const active = useSlideActive(index);
  return (
    <Slide index={index} contentClassName="s06b" backdrop={<DeckLivingField active={active} />}>
      <DeckEyebrow>{d06b.eyebrow}</DeckEyebrow>

      <ul className="s06b__fonts">
        {d06b.typefaces.map((t) => (
          <li className="s06b__font" key={t.name} style={{ fontFamily: t.varName }}>
            <span className="s06b__aa" aria-hidden>
              Aa
            </span>
            <span className="s06b__font-meta">
              <span className="s06b__font-name">{t.name}</span>
              <span className="s06b__font-role">{t.role}</span>
              <span className="s06b__alphabet" aria-hidden>
                ABCDEFGHIJKLMNÑOPQRSTUVWXYZ
                <br />
                abcdefghijklmnñopqrstuvwxyz
                <br />
                0123456789
              </span>
            </span>
          </li>
        ))}
      </ul>

      <ul className="s06b__palette" aria-label="Paleta de la marca">
        {bands.map((c) => (
          <li
            className="s06b__band"
            key={c.name}
            data-light={c.name === "Marfil" ? "" : undefined}
            style={{ background: c.token, flexGrow: WEIGHT[c.name] ?? 1 }}
          >
            <span className="s06b__band-name">{c.name}</span>
            <span className="s06b__band-meta">
              {c.role} · {c.hex}
            </span>
          </li>
        ))}
      </ul>
    </Slide>
  );
}
