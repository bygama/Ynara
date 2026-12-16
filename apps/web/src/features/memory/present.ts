import { formatEntryDate } from "@ynara/core/features/memory";
import { MODE_BY_ID } from "@ynara/core/features/modes";
import type { MemoryLayer, Mode } from "@ynara/shared-schemas";
import type { MemNode } from "./net";

/** Cómo se llama un recuerdo de cada capa, en singular (rótulos de la tarjeta y la lista). */
export const LAYER_SINGULAR: Record<MemoryLayer, string> = {
  semantic: "Hecho",
  episodic: "Momento",
  procedural: "Costumbre",
};

export type MemFilter = MemoryLayer | "all";

/** Los filtros de Memoria (DESIGN.md v6 §8): Todo, Hechos, Momentos, Costumbres. */
export const MEM_FILTERS: readonly { value: MemFilter; label: string }[] = [
  { value: "all", label: "Todo" },
  { value: "semantic", label: "Hechos" },
  { value: "episodic", label: "Momentos" },
  { value: "procedural", label: "Costumbres" },
];

/** «Sensible · se borra a los N días» (DESIGN.md v6 §12). */
export function sensitiveLabel(node: Pick<MemNode, "sensitive" | "retentionDays">): string | null {
  if (!node.sensitive) return null;
  return node.retentionDays
    ? `Sensible · se borra a los ${node.retentionDays} días`
    : "Sensible · se borra solo";
}

/** El rótulo chico de un recuerdo: tipo y cuándo (`Hecho · hace 3 días`). */
export function nodeMeta(node: MemNode, now: Date): string {
  return `${LAYER_SINGULAR[node.layer]} · ${formatEntryDate(node.date, now)}`;
}

/** Solo el cuándo, con mayúscula («Ayer», «Hace 2 días»): la franja de la pila. */
export function nodeWhen(node: Pick<MemNode, "date">, now: Date): string {
  const when = formatEntryDate(node.date, now);
  return when.charAt(0).toUpperCase() + when.slice(1);
}

/**
 * De dónde salió, en una línea. Un momento dice en qué modo fue la charla si el
 * resumen lo dejó (`presentDetail(...).mode`).
 */
export function sourceOf(node: Pick<MemNode, "layer" | "sessionId">, mode?: Mode): string {
  if (node.layer === "procedural") return "Lo fui notando con el tiempo.";
  if (node.layer === "episodic") {
    return mode
      ? `Un momento de una charla en ${MODE_BY_ID[mode].label}.`
      : "Un momento de una charla.";
  }
  return node.sessionId
    ? "Me lo contaste en una charla."
    : "Lo fui aprendiendo de lo que me contás.";
}

/**
 * Desde cuántos caracteres un recuerdo deja de ser una frase y pasa a ser un
 * resumen (los momentos llegan como un párrafo de dos a cinco oraciones). Una
 * frase va como título; un resumen, como texto que se lee.
 */
const LONG_QUOTE_CHARS = 100;

/** Si el recuerdo es un resumen largo (va en la letra de lectura, no de título). */
export function isLongQuote(text: string): boolean {
  return text.length > LONG_QUOTE_CHARS;
}

/** La forma y el color de cada capa en la red (sobre Noche profunda). */
export const LAYER_NODE_CLASS: Record<MemoryLayer, string> = {
  semantic: "is-fact",
  episodic: "is-moment",
  procedural: "is-habit",
};
