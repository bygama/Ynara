import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { DeckQr } from "@/components/deck/DeckQr";
import { Slide } from "@/components/deck/Slide";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { d13 } from "@/content/deck";
import "./Slide13.css";

/**
 * L13 · Lanzamiento — la demo. Mundo oscuro, registro CALMA. Estática.
 * A la izquierda el statement, la señal de «en vivo», el QR para que el público
 * la instale mientras la mostramos, y el plan B. A la derecha
 * lo que el público va a ver: un celular con la charla real de la demo (los dos
 * intercambios de d13.chats), en el tema Marfil de la app. Cada respuesta de
 * Ynara lleva el nodo de su modo.
 */
export function Slide13({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s13">
      <div className="s13__text">
        <DeckEyebrow>{d13.eyebrow}</DeckEyebrow>
        <h2 className="deck-title s13__statement">{d13.statement}</h2>
        <span className="s13__live">
          <span className="s13__dot" aria-hidden />
          en vivo
        </span>
        {/* Mientras mostramos la demo, el público la instala desde su asiento. */}
        <DeckQr className="s13__qr" />
        <p className="s13__fallback">{d13.fallback}</p>
      </div>

      <figure className="s13__phone" aria-label="La charla de la demo">
        <div className="s13__screen">
          <div className="s13__bar">
            <YnaraMark size={26} title="Ynara" />
            <span className="s13__bar-name">Ynara</span>
          </div>

          <ol className="s13__thread">
            {d13.chats.map((c) => (
              <li className="s13__turn" key={c.mode} data-mode={c.mode}>
                <p className="s13__bubble s13__bubble--user">{c.user}</p>
                <div className="s13__bubble s13__bubble--ynara">
                  <span className="s13__mode">
                    <span className="s13__node" aria-hidden />
                    {c.mode}
                  </span>
                  <p>{c.ynara}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className="s13__composer" aria-hidden>
            <span className="s13__composer-field" />
            <span className="s13__composer-diamond" />
          </div>
        </div>
      </figure>
    </Slide>
  );
}
