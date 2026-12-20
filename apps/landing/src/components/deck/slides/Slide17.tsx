import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { d17 } from "@/content/deck";
import "./Slide17.css";

/**
 * L17 · De la pretesis a la tesis — lo que prometimos, hecho. Mundo oscuro,
 * registro CALMA. Estática. Cada promesa es un tramo del HILO de la marca: arriba
 * un nodo hueco con lo que la pretesis prometía (inferido, todavía no), un
 * vínculo vertical, y abajo un nodo lleno con lo que se hizo (confirmado). Es la
 * misma gramática que la app usa para lo dicho y lo inferido. Arriba de cada
 * tramo, la pantalla real que lo cumple.
 */
export function Slide17({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s17">
      <div className="s17__head">
        <DeckEyebrow>{d17.eyebrow}</DeckEyebrow>
        <h2 className="deck-title s17__statement">{d17.statement}</h2>
      </div>

      <ul className="s17__list">
        {d17.promises.map((p) => (
          <li className="s17__item" key={p.title}>
            {/* la pantalla real (captura de la web con datos sintéticos) */}
            <figure className="s17__shot" data-count={p.shots.length}>
              {p.shots.map((src, i) => (
                <img
                  key={src}
                  className={`s17__img s17__img--${i}`}
                  src={src}
                  alt={i === 0 ? p.alt : ""}
                  loading="lazy"
                  decoding="async"
                />
              ))}
            </figure>
            <div className="s17__then">
              <span className="s17__node" aria-hidden />
              <span className="s17__when">Pretesis</span>
              <h3 className="s17__title">{p.title}</h3>
            </div>
            <div className="s17__now">
              <span className="s17__node s17__node--done" aria-hidden />
              <span className="s17__when s17__when--done">Hecho</span>
              <p className="s17__done">{p.done}</p>
            </div>
          </li>
        ))}
      </ul>
    </Slide>
  );
}
