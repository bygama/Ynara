"use client";

import { DeckVoice } from "@/components/deck/DeckVoice";
import { Slide } from "@/components/deck/Slide";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { dGracias } from "@/content/deck";
import "./SlideGracias.css";

/**
 * L19 · Gracias — cierre humano y bookend de la portada, en la noche. El logo de
 * la marca GRANDE (el lockup oficial en marfil, colosal, igual que en la L01), "Gracias" como remate arriba y los nombres del equipo al
 * pie. El deck abre y cierra sobre el mismo lockup, y la última palabra es de
 * Ynara: su audio, con el botón o la tecla `A`.
 */
export function SlideGracias({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="sgr">
      <div className="sgr__hero">
        <p className="sgr__word" data-reveal>
          {dGracias.word}
        </p>

        <div className="sgr__lockup" data-reveal>
          <YnaraLockup fluid tone="dark" className="sgr__mark" />
        </div>
      </div>

      <div className="sgr__foot">
        <DeckVoice index={index} {...dGracias.voice} />
        <p className="sgr__authors" data-reveal>
          {dGracias.authors.join("  ·  ")}
        </p>
      </div>
    </Slide>
  );
}
