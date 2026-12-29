import type { DeltaT } from "@/features/_shared/schemas";
import type { RangeId } from "@/stores/range";
import { fmtDelta, fmtInt } from "./time";

const BEFORE: Record<RangeId, string> = {
  "24h": "Las 24 horas de antes",
  "7d": "Los 7 días de antes",
  "30d": "Los 30 días de antes",
  "90d": "Los 90 días de antes",
};

/**
 * El período anterior en cantidades: con números chicos, «antes 3» se entiende y «+233%»
 * no. Un backend viejo no manda `previous`; ahí queda el porcentaje, salvo el 100% con
 * que marcaba «antes no había nada».
 */
export function compareCopy(delta: DeltaT, range: RangeId): string {
  if (delta.previous !== undefined) return beforeCopy(delta.previous, range);
  if (delta.direction === "flat") return "Igual que en el período anterior.";
  if (delta.pct === 100) return "";
  return `${fmtDelta(delta.pct)} contra el período anterior.`;
}

export function beforeCopy(previous: number, range: RangeId): string {
  return `${BEFORE[range]}, ${fmtInt(previous)}.`;
}
