"use client";

import { DeckGallery } from "@/components/deck/DeckGallery";
import { Slide } from "@/components/deck/Slide";
import { dMerch } from "@/content/deck";

/** Lanzamiento · merch, lo del escritorio: la lapicera en grande, las fundas y el soporte. */
export function SlideMerchEscritorio({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="deck-gallery">
      <DeckGallery
        eyebrow={dMerch.eyebrow}
        images={dMerch.desk.pieces}
        caption={dMerch.desk.caption}
        layout="mosaic"
      />
    </Slide>
  );
}
