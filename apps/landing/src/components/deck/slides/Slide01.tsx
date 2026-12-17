"use client";

import { Slide } from "@/components/deck/Slide";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { d01 } from "@/content/deck";
import "./Slide01.css";

/**
 * L01 · Presentarnos — portada. Mundo oscuro. El lockup oficial en marfil, colosal, la tagline arriba y SÓLO los nombres del equipo al pie (sin
 * rótulo institucional: la portada es marca + autores, nada más).
 */
export function Slide01({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="s01">
      {/* Bloque dominante: promesa + lockup viven juntos, centrados en el eje
          óptico. Sin banda muerta: el lockup pisa la tagline como un solo gesto. */}
      <div className="s01__hero">
        <p className="s01__tagline" data-reveal>
          {d01.tagline}
        </p>

        <div className="s01__lockup" data-reveal>
          <YnaraLockup fluid tone="dark" className="s01__mark" />
        </div>
      </div>

      <div className="s01__foot">
        <p className="s01__authors" data-reveal>
          {d01.authors.join("  ·  ")}
        </p>
      </div>
    </Slide>
  );
}
