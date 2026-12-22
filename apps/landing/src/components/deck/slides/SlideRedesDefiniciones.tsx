"use client";

import { DeckGallery } from "@/components/deck/DeckGallery";
import { Slide } from "@/components/deck/Slide";
import { dRedes } from "@/content/deck";

/** Promoción · redes: las dos definiciones, enteras y lado a lado. */
export function SlideRedesDefiniciones({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="deck-gallery">
      <DeckGallery
        eyebrow={dRedes.eyebrow}
        images={dRedes.definitions.pieces}
        caption={dRedes.definitions.caption}
        layout="row"
      />
    </Slide>
  );
}
