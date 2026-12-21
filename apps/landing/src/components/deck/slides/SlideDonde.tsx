import type { CSSProperties } from "react";
import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { dLanzDonde, dPromoDonde } from "@/content/deck";
import "./SlideDonde.css";

type Donde = {
  readonly eyebrow: string;
  readonly title: string;
  readonly place: string;
  readonly stops: readonly { readonly name: string; readonly what: string }[];
};

/**
 * Lámina de «dónde»: abre una sección antes de sus piezas. Arriba el titular y
 * el lugar; abajo, el recorrido como un tramo del HILO de la marca, con un nudo
 * por parada en el mismo orden que las láminas que siguen. Así cada pieza llega
 * con contexto. En la noche, estática.
 */
function SlideDonde({ index, data }: { index: number; data: Donde }) {
  const last = data.stops.length - 1;
  return (
    <Slide index={index} contentClassName="sld">
      <header className="sld__head">
        <DeckEyebrow>{data.eyebrow}</DeckEyebrow>
        <h2 className="deck-title sld__title" data-reveal>
          {data.title}
        </h2>
        <p className="sld__place" data-reveal>
          {data.place}
        </p>
      </header>

      <ol
        className="sld__route"
        style={{ "--stops": data.stops.length } as CSSProperties}
        data-reveal
      >
        {data.stops.map((stop, i) => (
          <li className="sld__stop" key={stop.name}>
            <span className={`sld__knot${i === last ? " sld__knot--end" : ""}`} aria-hidden />
            <h3 className="sld__name">{stop.name}</h3>
            <p className="sld__what">{stop.what}</p>
          </li>
        ))}
      </ol>
    </Slide>
  );
}

/** Abre Lanzamiento: Nerdearla, el Konex y el recorrido afuera → stand → escenario. */
export function SlideLanzDonde({ index }: { index: number }) {
  return <SlideDonde index={index} data={dLanzDonde} />;
}

/** Abre Promoción: dónde vive la campaña, en redes y en la calle. */
export function SlidePromoDonde({ index }: { index: number }) {
  return <SlideDonde index={index} data={dPromoDonde} />;
}
