import { formatEntryDate, groupByBucket, isFromOnboarding } from "@ynara/core/features/memory";
import { MODE_BY_ID } from "@ynara/core/features/modes";
import type {
  EpisodicMemoryOut,
  MemoryLayer,
  Mode,
  ProceduralMemoryOut,
} from "@ynara/shared-schemas";
import { type MemNode, TOPICS, topicOf } from "./net";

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

/** «27 de diciembre», con el año si no es el de `now`. */
function dayLabel(date: Date, now: Date): string {
  const day = date.toLocaleDateString("es-AR", { day: "numeric", month: "long" });
  return date.getFullYear() === now.getFullYear() ? day : `${day} de ${date.getFullYear()}`;
}

/** El día de un momento, que es su título: «Domingo 27 de diciembre». */
export function momentDay(node: Pick<MemNode, "date">, now: Date): string {
  const date = new Date(node.date);
  const weekday = date.toLocaleDateString("es-AR", { weekday: "long" });
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)} ${dayLabel(date, now)}`;
}

/**
 * Cuándo se borra solo un momento. El plazo corre desde que se guardó (`created_at`), no
 * desde cuándo pasó, y lo pasa a buscar una tarea diaria: por eso «después del».
 */
export function deletesAfter(
  item: Pick<EpisodicMemoryOut, "created_at" | "retention_days">,
  now: Date,
): string {
  const date = new Date(item.created_at);
  date.setDate(date.getDate() + item.retention_days);
  return `Se borra solo después del ${dayLabel(date, now)}.`;
}

/**
 * Qué tan presente tiene Ynara una costumbre, en cinco pasos y en palabras. Baja con el
 * tiempo si no la vuelve a notar; no mide si es cierta, así que nunca va el porcentaje.
 */
export function habitPresence(item: Pick<ProceduralMemoryOut, "confidence" | "stale">): {
  level: number;
  text: string;
} {
  const level = Math.min(5, Math.max(1, Math.round(item.confidence * 5)));
  if (item.stale) {
    return {
      level: Math.min(level, 2),
      text: "Casi no la tengo presente. Si no la vuelvo a notar, la olvido sola.",
    };
  }
  return item.confidence >= 0.7
    ? { level, text: "La tengo bien presente." }
    : { level, text: "La tengo menos presente: hace un tiempo que no la noto." };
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
export function sourceOf(node: Pick<MemNode, "layer" | "ref" | "sessionId">, mode?: Mode): string {
  if (node.layer === "procedural") {
    // En una costumbre, `ref` es su `key`.
    return isFromOnboarding({ key: node.ref })
      ? "Me lo contaste al empezar."
      : "Lo fui notando con el tiempo.";
  }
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

/** El comienzo de una charla sobre un recuerdo: citado, sin pasarse de largo. */
export function talkAbout(text: string): string {
  const quote = isLongQuote(text) ? `${text.slice(0, LONG_QUOTE_CHARS).trimEnd()}…` : text;
  return `Sobre esto que recordás: «${quote}». `;
}

/** «1 recuerdo», «230 recuerdos». */
export const countLabel = (n: number) => `${n} ${n === 1 ? "recuerdo" : "recuerdos"}`;

export type MemGrouping = "date" | "topic";
export type MemGroup = { name: string; nodes: MemNode[] };

/** Lo sensible no lleva tema (DESIGN.md §12): va junto, con su propio rótulo. */
const SENSITIVE_GROUP = "Sensibles";
const NO_TOPIC_GROUP = "Sin tema";
const TOPIC_ORDER = [...TOPICS.map(([name]) => name), NO_TOPIC_GROUP, SENSITIVE_GROUP];

/** La lista en grupos, por cuándo o por tema, sin grupos vacíos y en un orden fijo. */
export function groupNodes(nodes: readonly MemNode[], by: MemGrouping, now: Date): MemGroup[] {
  if (by === "date") {
    return groupByBucket(nodes, now).map((g) => ({ name: g.bucket, nodes: g.entries }));
  }
  const groups = new Map<string, MemNode[]>();
  for (const node of nodes) {
    const name = node.sensitive ? SENSITIVE_GROUP : (topicOf(node.text) ?? NO_TOPIC_GROUP);
    groups.set(name, [...(groups.get(name) ?? []), node]);
  }
  return TOPIC_ORDER.flatMap((name) => {
    const inGroup = groups.get(name);
    return inGroup ? [{ name, nodes: inGroup }] : [];
  });
}

/** La forma y el color de cada capa en la red (sobre Noche profunda). */
export const LAYER_NODE_CLASS: Record<MemoryLayer, string> = {
  semantic: "is-fact",
  episodic: "is-moment",
  procedural: "is-habit",
};
