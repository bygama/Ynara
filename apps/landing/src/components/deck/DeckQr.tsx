import { d18 } from "@/content/deck";
import "./DeckQr.css";

/**
 * El QR a /descargar de la web, para escanear desde el asiento. Va en la demo
 * (el público la prueba mientras la mostramos) y se repite en el cierre.
 */
export function DeckQr({ className }: { className?: string }) {
  return (
    <figure className={`deck-qr${className ? ` ${className}` : ""}`}>
      {/* biome-ignore lint/performance/noImgElement: SVG estático del QR, como las piezas de las láminas (override de biome.json para slides/**) */}
      <img className="deck-qr__code" src={d18.qr.img} alt={`Código QR a ${d18.qr.url}`} />
      <figcaption className="deck-qr__text">
        <span className="deck-qr__label">{d18.qr.label}</span>
        <span className="deck-qr__hint">{d18.qr.hint}</span>
      </figcaption>
    </figure>
  );
}
