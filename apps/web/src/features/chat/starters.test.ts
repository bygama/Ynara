import { describe, expect, it } from "vitest";
import type { ModeId } from "@/components/ui/modes";
import { dayPart, startersFor } from "./starters";

const MODES: ModeId[] = ["productividad", "estudio", "bienestar", "vida", "memoria"];

function at(hour: number): Date {
  return new Date(2026, 11, 6, hour, 30);
}

describe("dayPart", () => {
  it.each([
    [4, "noche"],
    [5, "manana"],
    [11, "manana"],
    [12, "tarde"],
    [19, "tarde"],
    [20, "noche"],
    [23, "noche"],
  ] as const)("a las %i es %s", (hour, part) => {
    expect(dayPart(at(hour))).toBe(part);
  });
});

describe("startersFor", () => {
  it("da una línea y dos arranques por modo y momento", () => {
    for (const mode of MODES) {
      for (const hour of [9, 15, 22]) {
        const { line, starters } = startersFor(mode, at(hour));
        expect(line.length).toBeGreaterThan(0);
        expect(starters).toHaveLength(2);
      }
    }
  });

  it("cambia con el momento del día", () => {
    expect(startersFor("productividad", at(9)).starters).not.toEqual(
      startersFor("productividad", at(22)).starters,
    );
  });

  it("no promete avisos que el producto no manda", () => {
    for (const mode of MODES) {
      for (const hour of [9, 15, 22]) {
        for (const text of startersFor(mode, at(hour)).starters) {
          expect(text).not.toMatch(/recordame|avisame|notific|nunca olvid/i);
        }
      }
    }
  });
});
