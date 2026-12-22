"use client";

import { DeckGallery } from "@/components/deck/DeckGallery";
import { Slide } from "@/components/deck/Slide";
import { dMerch } from "@/content/deck";

/** Lanzamiento · merch, lo que se usa: remera en grande, buzo y tote al lado. */
export function SlideMerchUso({ index }: { index: number }) {
  return (
    <Slide index={index} contentClassName="deck-gallery">
      <DeckGallery eyebrow={dMerch.eyebrow} images={dMerch.wear} layout="mosaic" />
    </Slide>
  );
}
