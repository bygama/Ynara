import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { d07 } from "@/content/deck";
import { site } from "@/content/ynara";
import "./Slide07.css";

/**
 * L07 · La landing — el recorrido de quien llega. Mundo oscuro, registro CALMA.
 * Lámina ESTÁTICA. Arriba, el statement y el support en dos columnas. Abajo, el
 * recorrido como un HILO (vínculo con nodos, la gramática de la marca) que va
 * de izquierda a derecha: inicio → precio → cierre, y bajo cada nodo su captura
 * real en una ventana de navegador. Las tres del mismo tamaño: es un camino, no
 * una heroína con dos de apoyo.
 */
// Rótulo de cada paso, derivado del alt (después del guión largo).
const stepOf = (alt: string) => {
  const s = alt.split("—").pop()?.trim() ?? "";
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function Slide07({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s07">
      <header className="s07__head">
        <div className="s07__title">
          <DeckEyebrow>{d07.eyebrow}</DeckEyebrow>
          <h2 className="deck-title">{d07.statement}</h2>
        </div>
        <p className="deck-lead s07__support">{d07.support}</p>
      </header>

      <ol className="s07__path">
        {d07.shots.map((shot) => (
          <li className="s07__stop" key={shot.img}>
            <span className="s07__node" aria-hidden />
            <span className="s07__label">{stepOf(shot.alt)}</span>
            <figure className="s07__window">
              <div className="s07__chrome" aria-hidden>
                <span className="s07__dot" />
                <span className="s07__dot" />
                <span className="s07__dot" />
                <span className="s07__addr">{site.domain}</span>
              </div>
              <img
                className="s07__shot"
                src={shot.img}
                alt={shot.alt}
                loading="lazy"
                decoding="async"
              />
            </figure>
          </li>
        ))}
      </ol>
    </Slide>
  );
}
