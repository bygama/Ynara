import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { DeckQr } from "@/components/deck/DeckQr";
import { Slide } from "@/components/deck/Slide";
import { d18 } from "@/content/deck";
import "./Slide18.css";

/**
 * L18 · Cierre — el finale, en la noche. Registro CALMA. Es el clímax: la
 * síntesis a gran escala (deck-title) cierra el arco humor↔memoria y el signoff
 * sella la voz. Desde arriba baja el hilo y termina en su rombo, justo sobre el
 * texto, como el final de la landing. Estática.
 *
 * En vez de un botón (nadie en la sala lo puede tocar), el cierre lleva el QR a
 * /descargar de la web, con la indicación de qué navegador usar en cada celular.
 */
const cut = d18.synthesis.indexOf(". ") + 1;
const RELIEF = d18.synthesis.slice(0, cut);
const ANSWER = d18.synthesis.slice(cut + 1);

export function Slide18({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s18">
      <span className="s18__strand" aria-hidden />

      <div className="s18__content">
        <DeckEyebrow>{d18.eyebrow}</DeckEyebrow>

        {/* La síntesis en dos tiempos: el alivio, en marfil suave; la respuesta,
            plena y más grande. Se parte por su propio punto, sin tocar el texto. */}
        <h1 className="deck-title s18__synthesis">
          <span className="s18__relief">{RELIEF}</span>
          <span className="s18__answer">{ANSWER}</span>
        </h1>

        <p className="deck-lead s18__signoff">{d18.signoff}</p>

        <DeckQr className="s18__qr" />
      </div>
    </Slide>
  );
}
