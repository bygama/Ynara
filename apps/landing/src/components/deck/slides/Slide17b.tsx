import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { d17b } from "@/content/deck";
import "./Slide17b.css";

/**
 * L17b · De la pretesis a la tesis — lo que sumamos sin haberlo prometido.
 * Mundo oscuro, registro CALMA. Estática. El statement y una línea sobre el modo
 * automático arriba; abajo, cuatro pantallas reales (capturas de la web con
 * datos sintéticos), cada una con su nodo, su título y una línea.
 */
export function Slide17b({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s17b">
      <div className="s17b__head">
        <DeckEyebrow>{d17b.eyebrow}</DeckEyebrow>
        <h2 className="deck-title s17b__statement">{d17b.statement}</h2>
        <p className="deck-lead s17b__lead">{d17b.lead}</p>
      </div>

      <ul className="s17b__list">
        {d17b.extras.map((e) => (
          <li className="s17b__item" key={e.title}>
            <img className="s17b__img" src={e.img} alt="" loading="lazy" decoding="async" />
            <div className="s17b__caption">
              <span className="s17b__node" aria-hidden />
              <h3 className="s17b__title">{e.title}</h3>
              <p className="s17b__body">{e.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </Slide>
  );
}
