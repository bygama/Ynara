import type { ReactNode } from "react";
import { DeckEyebrow } from "@/components/deck/DeckEyebrow";
import { Slide } from "@/components/deck/Slide";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { d04 } from "@/content/deck";
import "./Slide04.css";

/**
 * El problema — de ocho apps a una, como una pantalla de inicio. Mundo oscuro,
 * registro CAOS (violeta). Lámina ESTÁTICA (sin entrada): a la izquierda las ocho
 * apps como íconos, varias con notificaciones pendientes (la sobrecarga); a la
 * derecha, un solo ícono: Ynara. Cada lado lleva su titular. Los tres beats
 * irónicos firman al pie.
 */

// Glifos de línea (24×24, trazo 1.6) para cada app de d04.apps.
const GLYPHS: Record<string, ReactNode> = {
  Agenda: (
    <>
      <path d="M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19V3.5Z" />
      <path d="M9.5 8h5M9.5 11.5h5M6 17h12" />
    </>
  ),
  Notas: (
    <>
      <path d="M5 4.5h14v10l-5 5H5z" />
      <path d="M14 19.5v-5h5M8.5 9h7M8.5 12.5h4" />
    </>
  ),
  Recordatorios: (
    <>
      <path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </>
  ),
  "Una IA suelta": (
    <path d="M12 3.5c.6 4.4 2.1 5.9 6.5 6.5-4.4.6-5.9 2.1-6.5 6.5-.6-4.4-2.1-5.9-6.5-6.5 4.4-.6 5.9-2.1 6.5-6.5ZM18 15.5c.3 1.9.9 2.5 2.8 2.8-1.9.3-2.5.9-2.8 2.8-.3-1.9-.9-2.5-2.8-2.8 1.9-.3 2.5-.9 2.8-2.8Z" />
  ),
  Bienestar: (
    <path d="M12 19.5s-7.5-4.4-7.5-9.6A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.5 2.3c0 5.2-7.5 9.6-7.5 9.6Z" />
  ),
  Tareas: (
    <>
      <rect x="4.5" y="4.5" width="15" height="15" rx="3.5" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5" />
    </>
  ),
  Calendario: (
    <>
      <rect x="4" y="5.5" width="16" height="14" rx="2.5" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4M8 13.5h1.5M11.25 13.5h1.5M14.5 13.5h1.5M8 16.5h1.5M11.25 16.5h1.5" />
    </>
  ),
  "Notas de voz": (
    <>
      <rect x="9" y="3.5" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
    </>
  ),
};

// Notificaciones pendientes: la sobrecarga se lee en los globos.
const BADGES: Record<string, string> = {
  Agenda: "3",
  Recordatorios: "12",
  "Una IA suelta": "1",
  "Notas de voz": "9+",
  Calendario: "47",
};

const LAST_BEAT = d04.beats.length - 1;

export function Slide04({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s04">
      <div className="s04__eyebrow">
        <DeckEyebrow className="s04__rotulo">{d04.eyebrow}</DeckEyebrow>
      </div>

      {/* Antes: ocho apps. */}
      <section className="s04__side s04__side--before" aria-label="Antes">
        <p className="deck-h2 s04__title">{d04.problemLine}</p>
        <ul className="s04__apps" aria-label="Las ocho apps dispersas">
          {d04.apps.map((app) => (
            <li className="s04__app" key={app}>
              <span className="s04__tile">
                <svg
                  viewBox="0 0 24 24"
                  className="s04__glyph"
                  fill="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  {GLYPHS[app]}
                </svg>
                {BADGES[app] && <span className="s04__badge">{BADGES[app]}</span>}
              </span>
              <span className="s04__label">{app}</span>
            </li>
          ))}
        </ul>
      </section>

      <div className="s04__bridge" aria-hidden>
        <svg viewBox="0 0 56 24" fill="none" focusable="false" aria-hidden="true">
          <path
            d="M3 12 H50 M50 12 L40 4 M50 12 L40 20"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      {/* Después: una. */}
      <section className="s04__side s04__side--after" aria-label="Después">
        <p className="deck-h2 s04__title s04__title--answer">{d04.answerLine}</p>
        <div className="s04__one">
          <span className="s04__one-tile">
            <YnaraMark size={120} className="s04__one-mark" />
          </span>
          <span className="s04__label s04__label--one">Ynara</span>
        </div>
      </section>

      <ul className="s04__beats" aria-label="Apuntes del caos cotidiano">
        {d04.beats.map((beat, i) => {
          const isClosing = i === LAST_BEAT;
          // Cierre: acentúa la última palabra ("vos.") sin reescribir el copy.
          const cut = beat.lastIndexOf(" ");
          return (
            <li
              className={`deck-meta s04__beat${isClosing ? " s04__beat--closing" : ""}`}
              key={beat}
            >
              {isClosing && cut > -1 ? (
                <>
                  {beat.slice(0, cut + 1)}
                  <span className="s04__beat-accent">{beat.slice(cut + 1)}</span>
                </>
              ) : (
                beat
              )}
            </li>
          );
        })}
      </ul>
    </Slide>
  );
}
