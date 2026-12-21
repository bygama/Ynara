"use client";

import { Slide } from "@/components/deck/Slide";
import { Paper } from "@/components/journey/papers/Paper";
import { StickyNote } from "@/components/journey/papers/StickyNote";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { d01 } from "@/content/deck";
import "./Slide01.css";

/**
 * L01 · Presentarnos — portada, en la mesa. El lockup a color en el medio, la
 * tagline arriba y los nombres al pie; dos notas asoman por los bordes: el lío
 * queda afuera, la calma en el centro, como en la portada de la landing.
 */
export function Slide01({ index }: { index: number }) {
  return (
    <Slide
      index={index}
      contentClassName="s01"
      backdrop={
        <div className="s01__papers" aria-hidden>
          <div className="s01__paper s01__paper--a">
            <Paper>
              <StickyNote name="s01-a" lines={d01.notes[0]} />
            </Paper>
          </div>
          <div className="s01__paper s01__paper--b">
            <Paper>
              <StickyNote name="s01-b" color="green" lines={d01.notes[1]} />
            </Paper>
          </div>
        </div>
      }
    >
      <div className="s01__hero">
        <p className="s01__tagline" data-reveal>
          {d01.tagline}
        </p>

        <div className="s01__lockup" data-reveal>
          <YnaraLockup fluid tone="light" className="s01__mark" />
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
