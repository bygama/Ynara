"use client";

import { DeckGallery } from "@/components/deck/DeckGallery";
import { Slide } from "@/components/deck/Slide";
import { dRedes } from "@/content/deck";

/** Promoción · redes: dos posteos y la historia, del mismo alto. */
export function SlideRedesFormatos({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="deck-gallery">
      <DeckGallery
        eyebrow={dRedes.eyebrow}
        images={dRedes.formats.pieces}
        caption={dRedes.formats.caption}
        layout="row"
      />
    </Slide>
  );
}
