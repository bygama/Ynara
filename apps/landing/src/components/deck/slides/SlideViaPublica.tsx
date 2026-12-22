"use client";

import { DeckGallery } from "@/components/deck/DeckGallery";
import { Slide } from "@/components/deck/Slide";
import { dViaPublica } from "@/content/deck";

/** Promoción · vía pública: cartel, parada de colectivo y afiche en una sola lámina. */
export function SlideViaPublica({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="deck-gallery">
      <DeckGallery
        eyebrow={dViaPublica.eyebrow}
        images={dViaPublica.pieces}
        caption={dViaPublica.caption}
        columns={dViaPublica.columns}
      />
    </Slide>
  );
}
