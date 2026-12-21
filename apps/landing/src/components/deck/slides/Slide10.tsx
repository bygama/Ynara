"use client";

import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { Tag } from "@/components/journey/Tag";
import { d10 } from "@/content/deck";
import "./Slide10.css";

/**
 * L10 · Monetización — planes, en la noche. Como en el precio de la landing:
 * los dos planes son etiquetas de cartón colgadas del hilo, que cruza la lámina
 * de borde a borde y baja con el peso. El premium, el que se recomienda, cuelga
 * más abajo y en el cartón claro. A la izquierda, el titular y la promesa.
 */
export function Slide10({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s10">
      <header className="s10__top">
        <DeckEyebrow>{d10.eyebrow}</DeckEyebrow>
        <h2 className="deck-title s10__title" data-reveal>
          {d10.title}
        </h2>
        <p className="s10__note" data-reveal>
          <span className="s10__note-diamond" aria-hidden />
          {d10.note}
        </p>
      </header>

      <div className="s10__rack">
        <svg
          className="s10__rope"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M-20 150 L590 232 L840 285 L1020 190" />
        </svg>
        {d10.plans.map((plan, i) => (
          <div
            className="s10__hook"
            data-plan={plan.featured ? "more" : "free"}
            data-reveal
            key={plan.name}
            style={{ left: i === 0 ? "59%" : "84%", top: i === 0 ? "23.2%" : "28.5%" }}
          >
            <Tag className="s10__tag">
              <div className="s10__head">
                <h3 className="s10__name">{plan.name}</h3>
                {plan.featured ? <span className="s10__badge">Recomendado</span> : null}
              </div>
              <p className="s10__amount">
                <b>{plan.price}</b> <span>{plan.period}</span>
              </p>
              {"priceAlt" in plan ? <p className="s10__alt">{plan.priceAlt}</p> : null}
              <ul className="s10__feats">
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </Tag>
          </div>
        ))}
      </div>
    </Slide>
  );
}
