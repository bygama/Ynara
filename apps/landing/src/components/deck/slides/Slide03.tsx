import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { d03 } from "@/content/deck";
import "./Slide03.css";

/**
 * Storytelling — un día (humano). Mundo oscuro, registro CAOS (acento violeta).
 * Lámina ESTÁTICA. La pregunta interpela grande a la izquierda; a la derecha, las
 * cargas de la vida común como NOTAS ADHESIVAS amontonadas y torcidas (las mismas
 * de la foto de la lámina siguiente) y el golpe "Lo cargás vos, en tu cabeza."
 *
 * Copy VERBATIM de d03: el support se parte por su propia puntuación para
 * enumerar la carga (los fragmentos reconstruyen el texto exacto). No se reescribe.
 */

// Separa la enumeración (antes del último punto) del cierre, sin tocar el texto.
const [enumPart, closingPart] = (() => {
  const i = d03.support.indexOf(". ");
  return [d03.support.slice(0, i + 1), d03.support.slice(i + 2)];
})();

// Fragmentos de la carga: cada coma es una cosa más que cargás. El último
// fragmento conserva el punto final del original; reunidos = enumPart exacto.
const burdens = enumPart.split(", ");

export function Slide03({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s03">
      <header className="s03__head">
        <DeckEyebrow className="s03__rotulo">{d03.eyebrow}</DeckEyebrow>
        <h1 className="deck-title s03__statement">{d03.statement}</h1>
      </header>

      <div className="s03__load">
        {/* Las cargas, amontonadas: cada una en su nota, sin orden (son
            simultáneas). La posición y el giro de cada nota van en el CSS. */}
        <ul className="s03__notes" aria-label="La carga mental de una vida común">
          {burdens.map((b) => (
            <li className="s03__note" key={b}>
              {b.replace(/\.$/, "")}
            </li>
          ))}
        </ul>

        {/* Cierre: la conclusión que vuelve todo personal. Sube a intermedio
            (h2 contenido) para que lea como remate, no como un ítem más. */}
        <p className="deck-h2 s03__closing">{closingPart}</p>
      </div>
    </Slide>
  );
}
