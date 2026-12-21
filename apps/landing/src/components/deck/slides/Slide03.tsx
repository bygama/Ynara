import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { Paper } from "@/components/journey/papers/Paper";
import { StickyNote } from "@/components/journey/papers/StickyNote";
import { d03 } from "@/content/deck";
import "./Slide03.css";

/**
 * Storytelling — un día (humano). En la mesa, registro CAOS (acento violeta).
 * Lámina ESTÁTICA. La pregunta interpela grande a la izquierda; a la derecha, las
 * cargas de la vida común como NOTAS ADHESIVAS de la portada de la landing,
 * escritas con fibrón, amontonadas y torcidas, y el golpe "Lo cargás vos, en tu
 * cabeza."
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

// Una nota se escribe en renglones cortos: se corta antes de pasar ~11 letras.
const toLines = (text: string) =>
  text.split(" ").reduce<string[]>((lines, word) => {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= 11)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
    return lines;
  }, []);
const COLORS = ["yellow", "pink", "green", "yellow", "pink"] as const;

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
          {burdens.map((b, i) => (
            <li className="s03__note" key={b}>
              <Paper>
                <StickyNote
                  name={`s03-${i}`}
                  color={COLORS[i % COLORS.length]}
                  lines={toLines(b.replace(/\.$/, ""))}
                />
              </Paper>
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
