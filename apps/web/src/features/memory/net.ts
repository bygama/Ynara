import { habitPhrase, habitText } from "@ynara/core/features/memory";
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
  /**
   * Lo que se puede corregir: el texto de un hecho o el único dato de una costumbre. `null`
   * si solo se puede olvidar (los momentos y las costumbres de varios datos).
   */
  editable: string | null;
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
  editable: m.content,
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
  editable: null,
});

const fromProcedural = (m: ProceduralMemoryOut): MemNode => ({
  key: nodeKey("procedural", m.id),
  layer: "procedural",
  id: m.id,
  ref: m.key,
  text: habitPhrase(m),
  date: m.last_reinforced_at,
  sessionId: null,
  sensitive: false,
  retentionDays: null,
  editable: habitText(m)?.text ?? null,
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
 * solo vínculo «Misma charla» por recuerdo, hacia el más cercano en fecha. Lo
 * sensible queda suelto: no se cruza con nada (DESIGN.md §12).
 */
export function memoryLinks(all: readonly MemNode[]): MemLink[] {
  const nodes = all.filter((n) => !n.sensitive);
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

/**
 * Los vecinos que se pueden mostrar con su texto. Lo sensible no se cruza con nada: ni
 * muestra vecinos ni aparece como vecino de otro (DESIGN.md §12).
 */
export function neighborNodes(
  node: MemNode | undefined,
  links: readonly MemLink[],
  byKey: ReadonlyMap<string, MemNode>,
): { node: MemNode; why: string }[] {
  if (!node || node.sensitive) return [];
  return neighbors(node.key, links).flatMap(({ key, why }) => {
    const other = byKey.get(key);
    return other && !other.sensitive ? [{ node: other, why }] : [];
  });
}

export type LayoutBox = { width: number; height: number; rest: number; push: number };

/**
 * La caja de `layoutNet` para el tamaño real del lienzo: el largo en reposo de un
 * vínculo y la fuerza con que se separan los puntos crecen con el área, y con
 * muchos recuerdos el vínculo se acorta para que entren. Calibrada con las cajas
 * fijas de la demo (340×340 → 64 y 2400; 540×500 → 104 y 7600).
 */
export function layoutBox(width: number, height: number, count: number): LayoutBox {
  const w = Math.max(240, Math.round(width));
  const h = Math.max(240, Math.round(height));
  const area = w * h;
  const crowd = Math.min(1, Math.sqrt(24 / Math.max(1, count)));
  return {
    width: w,
    height: h,
    rest: Math.round(Math.sqrt(area) * 0.2 * crowd),
    push: Math.round(area * 0.028 * crowd),
  };
}

/** Cuántos vínculos tiene cada recuerdo (los que no aparecen, ninguno). */
export function degrees(links: readonly MemLink[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of links) {
    out.set(l.a, (out.get(l.a) ?? 0) + 1);
    out.set(l.b, (out.get(l.b) ?? 0) + 1);
  }
  return out;
}

/** El tamaño de un punto según sus vínculos: crece de a poco y tiene tope. */
export function nodeScale(degree: number): number {
  return 1 + Math.min(5, Math.max(0, degree)) * 0.09;
}

/**
 * El rótulo de un punto: las primeras palabras del recuerdo, cortadas en una
 * palabra entera, con «…» si quedó algo afuera.
 */
export function nodeLabel(text: string, max = 26): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean.replace(/[.,;:]+$/, "");
  const cut = clean.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  const head = (at > max * 0.5 ? cut.slice(0, at) : clean.slice(0, max)).replace(
    /[.,;:¿¡«(]+$/,
    "",
  );
  return `${head}…`;
}

/** Los recuerdos cuyo texto contiene lo buscado (sin tildes ni mayúsculas); `null` sin búsqueda. */
export function matchKeys(nodes: readonly MemNode[], search: string): Set<string> | null {
  const term = norm(search.trim());
  if (!term) return null;
  return new Set(nodes.filter((n) => norm(n.text).includes(term)).map((n) => n.key));
}

/** Un rectángulo en px de pantalla (relativos al mundo escalado). */
export type Rect = { x0: number; y0: number; x1: number; y1: number };
/** De qué lado del punto va el rótulo. Arriba y abajo, solo los que pueden (`vertical`). */
export type LabelSide = "left" | "right" | "above" | "below";
/**
 * Dónde va un rótulo: su lado y, arriba o abajo, cuánto se corre a un costado
 * del centro (`dx`, px de pantalla) para no pisar un punto o salirse de la ventana.
 */
export type LabelPlace = { side: LabelSide; dx: number };
/** Un rótulo que quiere lugar: su punto (ya escalado), su ancho y cuánto se separa del punto. */
export type LabelItem = { key: string; x: number; y: number; width: number; gap: number };

export const overlaps = (a: Rect, b: Rect) =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Cuánto se pisan dos cajas (px²). */
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * Un punto dibujado, como obstáculo: ningún rótulo ajeno le pasa por encima.
 * `dim`: el punto está bajado (.3, fuera del vecindario o de lo buscado); se
 * evita si hay otro lugar, pero no deja a nadie sin rótulo.
 */
export type DotBox = { key: string; rect: Rect; dim?: boolean };

/** La caja de un punto en px de pantalla, con `r` de radio (el dibujo, no la zona de toque). */
export const dotRect = (x: number, y: number, r: number): Rect => ({
  x0: x - r,
  y0: y - r,
  x1: x + r,
  y1: y + r,
});

/** Lo que el rótulo de arriba o de abajo se acerca al punto respecto de `gap` (ahí no hay letra al costado). */
export const LABEL_VERTICAL_TUCK = 4;
/** Arriba o abajo y corrido a un costado, cuánto del rótulo queda del otro lado del punto. */
const LABEL_VERTICAL_HANG = 12;

/**
 * La caja de un rótulo de `height` de alto de ese lado de su punto, en px de
 * pantalla. Arriba o abajo va centrado, corrido `dx`.
 */
export function labelRect(item: LabelItem, side: LabelSide, height: number, dx = 0): Rect {
  if (side === "above" || side === "below") {
    const near = item.gap - LABEL_VERTICAL_TUCK;
    const y0 = side === "below" ? item.y + near : item.y - near - height;
    const x0 = item.x - item.width / 2 + dx;
    return { x0, y0, x1: x0 + item.width, y1: y0 + height };
  }
  const x0 = side === "right" ? item.x + item.gap : item.x - item.gap - item.width;
  return { x0, y0: item.y - height / 2, x1: x0 + item.width, y1: item.y + height / 2 };
}

/**
 * Dónde va cada rótulo para que no se pisen (como en Obsidian, los que no
 * entran no se dibujan). Van en orden de importancia. Cada uno prueba primero
 * hacia afuera de la red (a la izquierda en la mitad derecha y al revés) y
 * después del otro lado; los primeros `vertical` (lo que se mira, lo buscado)
 * prueban además arriba y abajo del punto, centrados o corridos a un costado y
 * siempre adentro de la ventana. Gana el primer lugar que no choca con nada de
 * lo ya ubicado (ni con los `obstacles`, los nombres de las islas y la barra) ni
 * con los `dots`, los puntos que se ven (salvo el suyo); si solo quedan lugares
 * sobre un punto bajado (`dim`), va ahí; si tampoco, queda sin rótulo (`null`).
 * El primero (`keep`) se dibuja siempre: sin lugar libre, va donde menos tapa
 * (sin pisar otro rótulo si puede). `bounds` es la ventana a la vista: un rótulo
 * que no entra entero no se dibuja (no se corta contra el borde). Todo en px de
 * pantalla: los rótulos no crecen con el zoom, el espacio entre puntos sí.
 */
export function placeLabels(
  items: readonly LabelItem[],
  obstacles: readonly Rect[],
  bounds: Rect,
  {
    height = 18,
    keep = 0,
    vertical = keep,
    dots = [],
  }: { height?: number; keep?: number; vertical?: number; dots?: readonly DotBox[] } = {},
): Map<string, LabelPlace | null> {
  const out = new Map<string, LabelPlace | null>();
  const placed: Rect[] = [];
  const inside = (r: Rect) =>
    r.x0 >= bounds.x0 && r.x1 <= bounds.x1 && r.y0 >= bounds.y0 && r.y1 <= bounds.y1;
  const middle = (bounds.x0 + bounds.x1) / 2;
  items.forEach((item, i) => {
    if (out.has(item.key)) return;
    const outward: LabelSide = item.x > middle ? "left" : "right";
    const wanted: LabelPlace[] = [
      { side: outward, dx: 0 },
      { side: outward === "left" ? "right" : "left", dx: 0 },
    ];
    if (i < Math.max(keep, vertical)) {
      // Centrado y, si ahí no entra, corrido a un lado o al otro (el punto queda
      // cerca de una punta); siempre adentro de la ventana.
      const lo = bounds.x0 - (item.x - item.width / 2);
      const hi = bounds.x1 - (item.x + item.width / 2);
      const hang = Math.max(0, item.width / 2 - LABEL_VERTICAL_HANG);
      for (const side of ["above", "below"] as const) {
        if (lo > hi) continue;
        for (const dx of [0, hang, -hang]) {
          const at = Math.min(hi, Math.max(lo, dx));
          if (!wanted.some((w) => w.side === side && Math.abs(w.dx - at) < 1)) {
            wanted.push({ side, dx: at });
          }
        }
      }
    }
    const scored = wanted.flatMap((place) => {
      const r = labelRect(item, place.side, height, place.dx);
      if (!inside(r)) return [];
      const clear = !placed.some((p) => overlaps(p, r)) && !obstacles.some((o) => overlaps(o, r));
      let lit = 0;
      let dim = 0;
      for (const d of dots) {
        if (d.key === item.key) continue;
        const a = overlapArea(d.rect, r);
        if (d.dim) dim += a;
        else lit += a;
      }
      return [{ place, r, clear, lit, dim }];
    });
    const best =
      scored.find((c) => c.clear && c.lit === 0 && c.dim === 0) ??
      // Solo queda pisar un punto bajado: donde menos lo tape.
      [...scored].filter((c) => c.clear && c.lit === 0).sort((a, b) => a.dim - b.dim)[0] ??
      // El que se mira va igual: donde menos tape, mejor sin pisar otro rótulo.
      (i < keep
        ? ([...scored].sort(
            (a, b) => Number(b.clear) - Number(a.clear) || a.lit - b.lit || a.dim - b.dim,
          )[0] ?? null)
        : null);
    const place = best?.place ?? (i < keep ? { side: outward, dx: 0 } : null);
    out.set(item.key, place);
    if (place) placed.push(best?.r ?? labelRect(item, place.side, height, place.dx));
  });
  return out;
}

/**
 * Lo que el nombre de una isla lleva a la izquierda del texto: su diamante (6 px
 * girado, ≈ 8,5 de ancho) y un hueco de 8 px. El diamante se dibuja con esto.
 */
export const ISLAND_GAP = 8;
export const ISLAND_LEAD = ISLAND_GAP + 9;

/**
 * La caja del nombre de una isla en px de pantalla: el texto centrado en
 * `(x, y)` del mundo (ya escalado por `k`), de `width` px y un renglón de
 * `height` (la línea de base en `y`), con su diamante.
 */
export function islandRect(x: number, y: number, width: number, k: number, height = 18): Rect {
  return {
    x0: x * k - width / 2 - ISLAND_LEAD,
    y0: y * k - Math.round(height * 0.75),
    x1: x * k + width / 2,
    y1: y * k + Math.round(height * 0.3),
  };
}

/** El nombre de una isla que busca lugar: sus ubicaciones posibles (del mundo), en orden. */
export type IslandSpot = {
  key: string;
  /** Cuántos recuerdos tiene: la más grande elige primero. */
  size: number;
  at: readonly Point[];
  width: number;
};

/** El aire mínimo entre dos nombres de isla (si no, se leen como uno solo). */
const ISLAND_AIR = 8;

/**
 * Dónde va el nombre de cada isla (un punto del mundo) sin pisar un punto
 * (`dots`, px de pantalla) ni otro nombre (con `ISLAND_AIR` de por medio).
 * Prueba sus ubicaciones en orden; si ninguna entra, queda sin nombre (`null`).
 */
export function placeIslands(
  spots: readonly IslandSpot[],
  dots: readonly Rect[],
  k: number,
  height = 18,
): Map<string, Point | null> {
  const out = new Map<string, Point | null>();
  const placed: Rect[] = [];
  for (const spot of [...spots].sort((a, b) => b.size - a.size)) {
    const at = spot.at.find((p) => {
      const r = islandRect(p.x, p.y, spot.width, k, height);
      const aired = {
        x0: r.x0 - ISLAND_AIR,
        y0: r.y0 - ISLAND_AIR / 2,
        x1: r.x1 + ISLAND_AIR,
        y1: r.y1 + ISLAND_AIR / 2,
      };
      return !placed.some((q) => overlaps(q, aired)) && !dots.some((d) => overlaps(d, r));
    });
    out.set(spot.key, at ?? null);
    if (at) placed.push(islandRect(at.x, at.y, spot.width, k, height));
  }
  return out;
}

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
    // Lo sensible no tiene tema: ni siquiera el sector lo insinúa.
    const t = n.sensitive ? null : topicOf(n.text);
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
 * se repite. Los vínculos «Misma charla» cruzan entre islas pero no las funden, y
 * lo sensible no entra en ninguna.
 */
export function islands(all: readonly MemNode[], links: readonly MemLink[]): MemIsland[] {
  const nodes = all.filter((n) => !n.sensitive);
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
