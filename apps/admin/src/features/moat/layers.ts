import type { MoatLayerT } from "./schemas";

/** Los tres tipos de recuerdo, dichos por lo que guardan. */
export const LAYERS: readonly { id: MoatLayerT; label: string; blurb: string }[] = [
  {
    id: "semantic",
    label: "Datos",
    blurb: "Lo que sabe de cada persona: gustos, trabajo, familia.",
  },
  { id: "episodic", label: "Momentos", blurb: "Lo que pasó y se contó en una charla." },
  { id: "procedural", label: "Costumbres", blurb: "Cómo hace las cosas cada persona." },
];

export const LAYER_LABEL = Object.fromEntries(LAYERS.map((l) => [l.id, l.label])) as Record<
  MoatLayerT,
  string
>;
