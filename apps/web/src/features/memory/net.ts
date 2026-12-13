import { humanizeKey } from "@ynara/core/features/memory";
import type {
  EpisodicMemoryOut,
  MemoryItemOut,
  MemoryLayer,
  MemoryList,
  ProceduralMemoryOut,
  SemanticMemoryOut,
} from "@ynara/shared-schemas";

/**
 * La red de Memoria del diseño nuevo (demo `views.js → memoryLinks`, `layout`,
 * `islands`), en el cliente y sin back: los temas salen de palabras clave y los
 * vínculos «Misma charla», de la sesión de origen. Todo puro y determinista (el
 * mismo dibujo para la misma lista). Nada de esto se loguea ni se guarda.
 */

/** Un recuerdo de cualquier capa, aplanado para la red, la tarjeta y la lista. */
export type MemNode = {
  /** `capa:id`, único entre capas. */
  key: string;
  layer: MemoryLayer;
  /**
   * El UUID del recuerdo, en las tres capas. Es lo único que va a la URL
   * (`?recuerdo=`) y a cualquier clave de la interfaz: la `key` de una costumbre
   * es texto de la persona y no puede quedar en el historial ni en los logs.
   */
  id: string;
  /** El identificador del detalle en la API: el UUID, o la `key` en las costumbres. */
  ref: string;
  text: string;
  /** Fecha canónica (ISO): la que ordena. */
  date: string;
  /** Charla de origen (`null` en las costumbres y en los hechos sin charla). */
  sessionId: string | null;
  sensitive: boolean;
  /** Días hasta que se borra, si es un momento. */
  retentionDays: number | null;
};

export type MemLink = { a: string; b: string; why: string };
export type MemIsland = { keys: string[]; name: string };
export type Point = { x: number; y: number };

/** Por qué se unen dos recuerdos de temas distintos. */
export const SAME_CHAT = "Misma charla";

/** Tope de nodos de la red (la lista los muestra todos): la red se tiene que leer. */
export const NET_MAX_NODES = 60;

export const nodeKey = (layer: MemoryLayer, id: string) => `${layer}:${id}`;

const fromSemantic = (m: SemanticMemoryOut): MemNode => ({
  key: nodeKey("semantic", m.id),
  layer: "semantic",
  id: m.id,
  ref: m.id,
  text: m.content,
  date: m.created_at,
  sessionId: m.source_session_id,
  sensitive: false,
  retentionDays: null,
});

const fromEpisodic = (m: EpisodicMemoryOut): MemNode => ({
  key: nodeKey("episodic", m.id),
  layer: "episodic",
  id: m.id,
  ref: m.id,
  text: m.summary,
  date: m.occurred_at,
  sessionId: m.session_id,
  sensitive: m.is_sensitive,
  retentionDays: m.retention_days,
});

const fromProcedural = (m: ProceduralMemoryOut): MemNode => ({
  key: nodeKey("procedural", m.id),
  layer: "procedural",
  id: m.id,
  ref: m.key,
  text: humanizeKey(m.key),
  date: m.last_reinforced_at,
  sessionId: null,
  sensitive: false,
  retentionDays: null,
});

/** Un recuerdo del detalle (`GET /v1/memory/{layer}/{ref}`) como nodo. */
export function nodeFromItem(layer: MemoryLayer, item: MemoryItemOut): MemNode {
  if (layer === "semantic") return fromSemantic(item as SemanticMemoryOut);
  if (layer === "episodic") return fromEpisodic(item as EpisodicMemoryOut);
  return fromProcedural(item as ProceduralMemoryOut);
}

/** Aplana las tres capas, lo más reciente primero. */
export function toNodes(list: MemoryList): MemNode[] {
  const nodes: MemNode[] = [
    ...list.semantic.items.map(fromSemantic),
    ...list.episodic.items.map(fromEpisodic),
    ...list.procedural.items.map(fromProcedural),
  ];
  return nodes.sort((x, y) => y.date.localeCompare(x.date));
}

/** Minúsculas y sin tildes (los temas y el buscador). */
export const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Los temas, por palabra clave. El primero que aparece en el texto gana. */
export const TOPICS: readonly (readonly [string, RegExp])[] = [
  [
    "Estudio",
    /estudi|parcial|examen|facu|tesis|materia|clase|curso|capitulo|universidad|programacion/,
  ],
  ["Trabajo", /trabaj|cliente|reunion|proyecto|entrega|oficina|equipo|jefe|brief|kickoff/],
  ["Descanso", /dorm|durm|sueno|cansad|descans|quemad|pantalla|de noche|a la manana/],
  ["Cómo estás", /ansied|estres|triste|animo|angusti|terapia|sentis|sentiste/],
  ["Salud", /salud|medic|dentista|gimnasio|correr|running|ejercicio|deporte|comida|dieta/],
  ["Tu gente", /herman|amig|familia|mama|papa|pareja|novi|futbol|cumple/],
  ["Planes", /viaj|vacacion|finde|pelicul|serie|musica|libro|ajedrez|salir/],
];

/** El tema principal de un recuerdo, o `null` si no habla de ninguno conocido. */
export function topicOf(text: string): string | null {
  const t = norm(text);
  return TOPICS.find(([, re]) => re.test(t))?.[0] ?? null;
}

/**
 * Vínculos ralos, para que la red se lea con muchos recuerdos: dentro de cada
 * tema, un hilo por fecha (y un cierre si el tema es grande); entre temas, un
 * solo vínculo «Misma charla» por recuerdo, hacia el más cercano en fecha.
 */
export function memoryLinks(nodes: readonly MemNode[]): MemLink[] {
  const out: MemLink[] = [];
  const seen = new Set<string>();
  const add = (a: MemNode, b: MemNode, why: string) => {
    if (a.key === b.key) return;
    const k = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ a: a.key, b: b.key, why });
  };
  const topic = new Map(nodes.map((n) => [n.key, topicOf(n.text)]));
  const groups = new Map<string, MemNode[]>();
  for (const n of nodes) {
    const t = topic.get(n.key);
    if (!t) continue;
    const g = groups.get(t) ?? [];
    g.push(n);
    groups.set(t, g);
  }
  for (const [t, g] of groups) {
    const byDate = [...g].sort((x, y) => x.date.localeCompare(y.date));
    for (let i = 1; i < byDate.length; i++) {
      const prev = byDate[i - 1];
      const cur = byDate[i];
      if (prev && cur) add(prev, cur, t);
    }
    const first = byDate[0];
    const last = byDate[byDate.length - 1];
    if (byDate.length > 3 && first && last) add(first, last, t);
  }
  for (const n of nodes) {
    if (!n.sessionId) continue;
    const t = topic.get(n.key);
    const peers = nodes.filter(
      (x) => x.key !== n.key && x.sessionId === n.sessionId && topic.get(x.key) !== t,
    );
    const ms = Date.parse(n.date);
    const nearest = peers.sort(
      (p, q) => Math.abs(Date.parse(p.date) - ms) - Math.abs(Date.parse(q.date) - ms),
    )[0];
    if (nearest) add(n, nearest, SAME_CHAT);
  }
  return out;
}

/** Los vecinos de un recuerdo en la red, con el porqué del vínculo. */
export function neighbors(key: string, links: readonly MemLink[]): { key: string; why: string }[] {
  return links
    .filter((l) => l.a === key || l.b === key)
    .map((l) => ({ key: l.a === key ? l.b : l.a, why: l.why }));
}

export type LayoutBox = { width: number; height: number; rest: number; push: number };

/**
 * Ubica los nodos: los vinculados se acercan, el resto se separa, y el dibujo se
 * estira para usar la caja (sin amontonarse en el centro). Arranca por temas,
 * cada uno en su sector del círculo, así las islas no se cruzan. Siempre da el
 * mismo dibujo.
 */
export function layoutNet(
  nodes: readonly MemNode[],
  links: readonly MemLink[],
  { width: W, height: H, rest, push }: LayoutBox,
): Map<string, Point> {
  const rank = (n: MemNode) => {
    const t = topicOf(n.text);
    const i = TOPICS.findIndex(([name]) => name === t);
    return i === -1 ? TOPICS.length : i;
  };
  const order = [...nodes].sort((a, b) => rank(a) - rank(b));
  const P = order.map((n, i) => {
    const t = (i / Math.max(1, order.length)) * Math.PI * 2;
    return {
      key: n.key,
      x: W / 2 + Math.cos(t) * W * 0.3,
      y: H / 2 + Math.sin(t) * H * 0.3,
      fx: 0,
      fy: 0,
    };
  });
  const by = new Map(P.map((q) => [q.key, q]));
  for (let it = 0; it < 300; it++) {
    for (const q of P) {
      q.fx = (W / 2 - q.x) * 0.006;
      q.fy = (H / 2 - q.y) * 0.008;
    }
    for (let i = 0; i < P.length; i++) {
      for (let j = i + 1; j < P.length; j++) {
        const u = P[i];
        const v = P[j];
        if (!u || !v) continue;
        const dx = u.x - v.x;
        const dy = u.y - v.y;
        const d = Math.max(14, Math.hypot(dx, dy));
        const f = push / (d * d);
        u.fx += (dx / d) * f;
        u.fy += (dy / d) * f;
        v.fx -= (dx / d) * f;
        v.fy -= (dy / d) * f;
      }
    }
    for (const l of links) {
      const u = by.get(l.a);
      const v = by.get(l.b);
      if (!u || !v) continue;
      const dx = v.x - u.x;
      const dy = v.y - u.y;
      const d = Math.hypot(dx, dy) || 1;
      const f = (d - rest) * 0.02;
      u.fx += (dx / d) * f;
      u.fy += (dy / d) * f;
      v.fx -= (dx / d) * f;
      v.fy -= (dy / d) * f;
    }
    for (const q of P) {
      q.x = Math.min(W - 30, Math.max(30, q.x + q.fx));
      q.y = Math.min(H - 26, Math.max(44, q.y + q.fy));
    }
  }
  // Estirar a la caja, con tope (tres puntos no se van a las esquinas).
  if (P.length > 1) {
    const xs = P.map((q) => q.x);
    const ys = P.map((q) => q.y);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const sx = Math.min(2, (W - 76) / Math.max(1, x1 - x0));
    const sy = Math.min(2, (H - 84) / Math.max(1, y1 - y0));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const my = 44 + (H - 84) / 2;
    for (const q of P) {
      q.x = W / 2 + (q.x - cx) * sx;
      q.y = my + (q.y - cy) * sy;
    }
  } else if (P[0]) {
    P[0].x = W / 2;
    P[0].y = H / 2;
  }
  return new Map(P.map((q) => [q.key, { x: q.x, y: q.y }]));
}

/**
 * Islas de la red (recuerdos unidos por su tema) con el nombre del tema que más
 * se repite. Los vínculos «Misma charla» cruzan entre islas pero no las funden.
 */
export function islands(nodes: readonly MemNode[], links: readonly MemLink[]): MemIsland[] {
  const root = new Map(nodes.map((n) => [n.key, n.key]));
  const find = (key: string): string => {
    let k = key;
    for (let parent = root.get(k); parent !== undefined && parent !== k; parent = root.get(k)) {
      k = parent;
    }
    return k;
  };
  const topical = links.filter((l) => l.why !== SAME_CHAT && root.has(l.a) && root.has(l.b));
  for (const l of topical) root.set(find(l.a), find(l.b));
  const groups = new Map<string, { keys: string[]; why: Map<string, number> }>();
  for (const n of nodes) {
    const r = find(n.key);
    const g = groups.get(r) ?? { keys: [], why: new Map<string, number>() };
    g.keys.push(n.key);
    groups.set(r, g);
  }
  for (const l of topical) {
    const g = groups.get(find(l.a));
    if (g) g.why.set(l.why, (g.why.get(l.why) ?? 0) + 1);
  }
  const out: MemIsland[] = [];
  for (const g of groups.values()) {
    if (g.keys.length < 2) continue;
    const name = [...g.why.entries()].sort((p, q) => q[1] - p[1])[0]?.[0];
    if (name) out.push({ keys: g.keys, name });
  }
  return out;
}
