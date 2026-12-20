"use client";

import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { useSlideActive } from "@/components/deck/deck-context";
import { DeckLivingField } from "@/components/deck/living-field/DeckLivingField";
import { Slide } from "@/components/deck/Slide";
import { emphasizeYnara } from "@/components/deck/ynara-emphasis";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { d06a } from "@/content/deck";
import "./Slide06a.css";

/**
 * L06a · Desarrollo de la marca — NOMBRE E ISOTIPO, como una ANATOMÍA de la
 * marca. Mundo marfil, registro NODOS, sobre el campo vivo de la app. Estática.
 * A la izquierda el nombre en grande, anotado con su origen; a la derecha el
 * isotipo grande con dos anotaciones (nodo + vínculo, la gramática de la marca)
 * que señalan su parte: el diamante y la figura.
 */
// Dónde señala cada anotación, en fracciones de la caja del isotipo (viewBox de
// YnaraMark): el centro del diamante y el medio del brazo derecho de la Y.
const TARGETS = [
  { x: 0.5, y: 0.15 },
  { x: 0.8, y: 0.42 },
] as const;
// El orden de d06a.notes es figura → diamante; la anatomía va de arriba abajo.
const NOTES = [d06a.notes[1], d06a.notes[0]] as const;

const cut = d06a.etymology.indexOf(". ") + 1;
const ETYMOLOGY = [d06a.etymology.slice(0, cut), d06a.etymology.slice(cut + 1)] as const;

export function Slide06a({ index }: { index: number }) {
  const active = useSlideActive(index);
  return (
    <Slide index={index} contentClassName="s06a" backdrop={<DeckLivingField active={active} />}>
      <div className="s06a__name">
        <DeckEyebrow>{d06a.eyebrow}</DeckEyebrow>
        <p className="s06a__word">Ynara</p>
        {/* El nombre lleva su anotación, igual que las partes del isotipo. */}
        <div className="s06a__origin">
          <span className="s06a__node" aria-hidden />
          <span className="s06a__stem" aria-hidden />
          <div className="s06a__text">
            <p className="s06a__key">El nombre</p>
            {/* una frase por línea: el corte cae en el punto, no en «La / única» */}
            <p className="s06a__val">
              {ETYMOLOGY[0]}
              <br />
              {ETYMOLOGY[1]}
            </p>
          </div>
        </div>
      </div>

      <div className="s06a__anatomy">
        <YnaraMark size={400} className="s06a__mark" title="Isotipo de Ynara" />
        {NOTES.map((note, i) => {
          const t = TARGETS[i] ?? TARGETS[0];
          return (
            <div
              className="s06a__note"
              key={note.k}
              style={
                {
                  "--tx": `${t.x * 100}%`,
                  "--ty": `${t.y * 100}%`,
                } as React.CSSProperties
              }
            >
              {/* nodo sobre la parte señalada + vínculo hasta el texto */}
              <span className="s06a__node" aria-hidden />
              <span className="s06a__link" aria-hidden />
              <div className="s06a__text">
                <p className="s06a__key">{note.k}</p>
                <p className="s06a__val">{emphasizeYnara(note.v)}</p>
              </div>
            </div>
          );
        })}
      </div>
    </Slide>
  );
}
