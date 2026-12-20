"use client";

import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { useSlideActive } from "@/components/deck/deck-context";
import { DeckLivingField } from "@/components/deck/living-field/DeckLivingField";
import { Slide } from "@/components/deck/Slide";
import { d10 } from "@/content/deck";
import "./Slide10.css";

/**
 * L10 · Monetización — planes. Mundo marfil, registro calma (azul). Estática.
 * Dos planes como un ESCALÓN: el gratuito sobre papel, el premium en la
 * superficie de marca (azul pleno, letra marfil) y un paso más alto, porque es
 * a donde se sube. Las filas de los dos planes comparten la grilla (subgrid),
 * así precio y beneficios quedan a la misma altura. El cierre, centrado abajo,
 * es una promesa con su diamante.
 */
export function Slide10({ index }: { index: number }) {
  const active = useSlideActive(index);
  return (
    <Slide index={index} contentClassName="s10" backdrop={<DeckLivingField active={active} />}>
      <header className="s10__top">
        <DeckEyebrow>{d10.eyebrow}</DeckEyebrow>
        <h2 className="deck-h2 s10__title">{d10.title}</h2>
      </header>

      <div className="s10__plans">
        {d10.plans.map((plan) => (
          <article className={`s10__plan${plan.featured ? " is-featured" : ""}`} key={plan.name}>
            <div className="s10__head">
              <h3 className="s10__name">{plan.name}</h3>
              {plan.featured ? <span className="s10__tag">Recomendado</span> : null}
            </div>

            <div className="s10__price-row">
              <span className="s10__price">{plan.price}</span>
              <span className="s10__period">{plan.period}</span>
            </div>
            {/* fila reservada en los dos planes (subgrid): el gratuito no tiene */}
            <p className="s10__price-alt">{"priceAlt" in plan ? plan.priceAlt : null}</p>

            <ul className="s10__feats">
              {plan.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      <p className="s10__note">
        <span className="s10__note-diamond" aria-hidden />
        {d10.note}
      </p>
    </Slide>
  );
}
