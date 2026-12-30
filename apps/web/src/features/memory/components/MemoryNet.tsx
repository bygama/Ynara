"use client";

import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import {
  type DotBox,
  degrees,
  dotRect,
  ISLAND_GAP,
  ISLAND_LEAD,
  islandRect,
  islands,
  LABEL_VERTICAL_TUCK,
  type LayoutBox,
  labelRect,
  layoutBox,
  layoutNet,
  type MemLink,
  type MemNode,
  nodeLabel,
  nodeScale,
  overlaps,
  type Point,
  placeIslands,
  placeLabels,
  type Rect,
} from "../net";
import { LAYER_NODE_CLASS, nodeMeta } from "../present";
import {
  centerOn,
  durationFrom,
  frame as frameView,
  HOME,
  isHome,
  LABELS_ZOOM,
  reveal,
  type Size,
  sameView,
  toScreen,
  type View,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
} from "../viewport";
import { type Flight, flightFrom } from "./flyToSheet";
import { NetTools } from "./NetTools";
import { onNode, useNetViewport } from "./useNetViewport";
import { useNodeDrag } from "./useNodeDrag";

/** Un pedido de llevar la vista a unos puntos (una isla, lo que se buscó). */
export type NetFrame = {
  keys: readonly string[];
  /** Cambia en cada pedido: el mismo grupo se puede pedir dos veces. */
  id: number;
  /** Con el resorte suave (un click) o al instante (el teclado). */
  animate: boolean;
};

type Props = {
  /** Los nodos de la red (ya acotados) y sus vínculos. */
  nodes: readonly MemNode[];
  links: readonly MemLink[];
  /** Los que pasan el filtro: el resto se apaga y la red se reacomoda. */
  visible: ReadonlySet<string>;
  selected: string | null;
  /** La caja por si el lienzo no se puede medir (los tests). En el navegador manda el tamaño real. */
  box: LayoutBox;
  /** Lo que coincide con la búsqueda (`null` sin búsqueda): el resto baja, no se va. */
  matches?: ReadonlySet<string> | null;
  /** Llevar la vista a un grupo de puntos. */
  frame?: NetFrame | null;
  /** Para decir cuándo fue lo sensible, que no muestra su texto. */
  now: Date;
  /** El buscador, en la barra de la red junto a los controles de la vista. */
  search?: ReactNode;
  /** El foco pasó a un punto (con las flechas o con Tab): queda elegido. */
  onSelect: (key: string) => void;
  /**
   * Tocar un punto (o Enter / Espacio): se enciende y abre su hoja. Con el
   * puntero llega `from`, de dónde sale el punto que viaja a la hoja.
   */
  onOpen: (key: string, from: Flight | null) => void;
};

/** Aire al pie del lienzo para la barra (buscador y controles): ningún punto se ubica debajo. */
const TOOLS_RESERVE = 48;
/** Aire alrededor del punto elegido con el teclado cuando la vista lo sigue. */
const REVEAL_MARGIN = 56;
/** Hasta cuántas coincidencias de la búsqueda muestran su rótulo (más, se pisan). */
const LABELLED_MATCHES = 8;
const NO_MOVES: ReadonlyMap<string, Point> = new Map();
/** Cada cuánto zoom (en escala logarítmica) se vuelven a repartir los rótulos. */
const LABEL_STEP = 0.15;
/** Cuánto se mueve la vista (px) antes de volver a repartir los rótulos en medio de un gesto. */
const LABEL_PAN = 24;
/** Cuánto después del último cuadro de un gesto se reparten con la vista exacta. */
const LABEL_SETTLE_MS = 120;
/**
 * El borde de la ventana que ningún rótulo pisa: con la vista movida, el mismo
 * que la máscara del lienzo (`.y-mem-net.is-roam`, `--s3`); en reposo, apenas.
 */
const EDGE_ROAM = 16;
const EDGE_REST = 4;
/** Ancho de una letra de los rótulos, por si no se pueden medir (los tests). */
const CHAR_PX = 7;
/** El aire extra entre el nombre de una isla y un punto (≈ 8 px en total con el de `dotRadius`). */
const ISLAND_DOT_AIR = 5;
/** El radio de un punto como obstáculo de los rótulos (el dibujo más aire, no la zona de toque). */
const dotRadius = (scale: number, selected: boolean) => (selected ? 18 : 5 * scale + 3);
/** El nombre de una isla: centrado sobre su punto más alto (o debajo del más bajo), adentro del lienzo. */
type Spot = {
  key: string;
  name: string;
  keys: readonly string[];
  x: number;
  y: number;
  width: number;
  /** No entra sin pisar un punto u otro nombre: no se dibuja. */
  crowded: boolean;
};

/**
 * La red se teje una sola vez por sesión (la primera visita); después entra y
 * listo. La marca vive en `sessionStorage` (sobrevive a recargar la pestaña) y,
 * si no se puede escribir, en memoria.
 */
const WOVEN_KEY = "ynara.mem.woven";
let wovenHere = false;
function wasWoven(): boolean {
  if (wovenHere) return true;
  try {
    return window.sessionStorage.getItem(WOVEN_KEY) === "1";
  } catch {
    return false;
  }
}
function markWoven(): void {
  wovenHere = true;
  try {
    window.sessionStorage.setItem(WOVEN_KEY, "1");
  } catch {
    // Sin almacenamiento: alcanza con la marca en memoria.
  }
}
/** Solo para los tests: como si la sesión empezara de nuevo. */
export function resetWeave(): void {
  wovenHere = false;
  try {
    window.sessionStorage.removeItem(WOVEN_KEY);
  } catch {
    // Nada que borrar.
  }
}

/**
 * El tamaño real del lienzo. `undefined` mientras no se midió (los puntos no se
 * dibujan: si no, saltarían de una caja a otra); `null` si no se puede medir.
 * Mientras cambia (redimensionar la ventana) espera a que se asiente: el dibujo
 * no se recalcula por cuadro.
 */
function useCanvasSize(ref: RefObject<HTMLElement | null>): Size | null | undefined {
  const [size, setSize] = useState<Size | null | undefined>(undefined);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = (): Size | null =>
      el.clientWidth > 0 && el.clientHeight > 0
        ? { width: el.clientWidth, height: el.clientHeight }
        : null;
    setSize(read());
    if (typeof ResizeObserver === "undefined") return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const next = read();
        setSize((prev) =>
          prev && next && prev.width === next.width && prev.height === next.height ? prev : next,
        );
      }, 140);
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [ref]);
  return size;
}

/** ¿La caja `r` entra entera en `w`? */
const within = (r: Rect, w: Rect) => r.x0 >= w.x0 && r.x1 <= w.x1 && r.y0 >= w.y0 && r.y1 <= w.y1;

const sameRect = (a: Rect, b: Rect) =>
  Math.abs(a.x0 - b.x0) < 0.5 &&
  Math.abs(a.y0 - b.y0) < 0.5 &&
  Math.abs(a.x1 - b.x1) < 0.5 &&
  Math.abs(a.y1 - b.y1) < 0.5;

/** ¿El foco llegó con el teclado? (un click también enfoca, pero no muestra el anillo). */
function focusedByKeyboard(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

/**
 * La red que se lee y se recorre (demo `views.js → memoriaView`, con el lienzo
 * de un grafo): cada punto es un recuerdo y un vínculo une los que hablan de lo
 * mismo o salieron de la misma charla. Cada isla lleva el nombre de su tema. El
 * elegido se vuelve diamante y se encienden sus vínculos.
 *
 * - **Lienzo.** Ocupa su contenedor (el dibujo se calcula para ese tamaño) y se
 *   recorre: arrastrar el fondo, Ctrl o ⌘ + rueda, pellizco y tres controles
 *   (`useNetViewport`). Los puntos y los rótulos no cambian de tamaño con el
 *   zoom: lo que crece es el espacio entre ellos.
 * - **Vecindario.** Pasar el cursor por un punto (o enfocarlo con el teclado) lo
 *   deja pleno con sus vecinos y sus vínculos, baja el resto y muestra su rótulo
 *   (las primeras palabras del recuerdo). Desde un zoom de 1,6 se leen todos.
 * - **Arrastre.** Un punto se agarra y se mueve (`useNodeDrag`); queda donde lo
 *   dejaste hasta que encuadrás.
 * - **Búsqueda.** Lo que no coincide baja de opacidad, sin reordenar nada.
 *
 * Teclado: la red es una sola parada de Tab (el elegido, o el más nuevo). Las
 * flechas recorren los puntos en el orden de la lista (del más nuevo al más
 * viejo), Inicio y Fin van a los extremos, Enter o Espacio abren la hoja, `+` y
 * `-` acercan y alejan, `0` encuadra y Escape suelta el vecindario. La vista
 * sigue al punto elegido. El elegido se anuncia con `aria-current`.
 */
// react-doctor-disable-next-line react-doctor/no-giant-component
export function MemoryNet({
  nodes,
  links,
  visible,
  selected,
  box,
  matches = null,
  frame = null,
  now,
  search,
  onSelect,
  onOpen,
}: Props) {
  const reduced = useReducedMotion();
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const layerRef = useRef<SVGGElement>(null);
  const size = useCanvasSize(canvasRef);
  const ready = size !== undefined;
  const world = useMemo<Size>(() => size ?? { width: box.width, height: box.height }, [size, box]);

  const filtered = visible.size !== nodes.length;
  const shown = useMemo(() => nodes.filter((n) => visible.has(n.key)), [nodes, visible]);
  const sub = useMemo(
    () => links.filter((l) => visible.has(l.a) && visible.has(l.b)),
    [links, visible],
  );
  const base = useMemo(
    () =>
      layoutNet(
        nodes,
        links,
        size ? layoutBox(size.width, size.height - TOOLS_RESERVE, nodes.length) : box,
      ),
    [nodes, links, size, box],
  );
  const layout = useMemo(
    () =>
      filtered
        ? layoutNet(
            shown,
            sub,
            size ? layoutBox(size.width, size.height - TOOLS_RESERVE, shown.length) : box,
          )
        : base,
    [filtered, shown, sub, size, box, base],
  );

  // Los puntos que moviste, en fracciones del lienzo (así sobreviven a un cambio
  // de tamaño). Duran lo que la visita; «Encuadrar» los devuelve a su lugar.
  const [moved, setMoved] = useState(NO_MOVES);
  const pos = useMemo(() => {
    if (moved.size === 0) return layout;
    const out = new Map(layout);
    for (const [key, at] of moved) {
      if (out.has(key)) out.set(key, { x: at.x * world.width, y: at.y * world.height });
    }
    return out;
  }, [layout, moved, world]);

  // Los vínculos y los nombres de isla se dibujan con `drawn`, que va un paso
  // atrás de `pos`: cuando la red se reordena (un filtro, encuadrar, otro tamaño)
  // se apagan, los puntos viajan con el resorte y recién ahí se trazan en su
  // lugar nuevo (demo: `.moving`). La primera ubicación y soltar un punto no
  // pasan por eso (`quiet`): ya están donde tienen que estar.
  const [drawn, setDrawn] = useState(pos);
  const [moving, setMoving] = useState(false);
  const drawnRef = useRef(pos);
  const quiet = useRef(true);
  useLayoutEffect(() => {
    if (drawnRef.current === pos) return;
    const settle = () => {
      drawnRef.current = pos;
      setDrawn(pos);
      setMoving(false);
    };
    if (reduced || quiet.current || !ready) {
      if (ready) quiet.current = false;
      settle();
      return;
    }
    setMoving(true);
    const svg = svgRef.current;
    const smooth = svg
      ? durationFrom(getComputedStyle(svg).getPropertyValue("--d-smooth"), 450)
      : 450;
    const timer = window.setTimeout(settle, smooth * 0.6);
    return () => window.clearTimeout(timer);
  }, [pos, reduced, ready]);

  const groups = useMemo(() => islands(shown, sub), [shown, sub]);
  const degree = useMemo(() => degrees(sub), [sub]);
  const nearOf = useCallback(
    (key: string | null) => {
      const out = new Set<string>();
      if (!key) return out;
      for (const l of sub) {
        if (l.a === key) out.add(l.b);
        if (l.b === key) out.add(l.a);
      }
      return out;
    },
    [sub],
  );
  const near = useMemo(() => nearOf(selected), [nearOf, selected]);

  // El vecindario a la vista: el punto bajo el cursor, el que se arrastra o el
  // enfocado con el teclado. Es temporal: Escape lo suelta.
  const [hover, setHover] = useState<string | null>(null);
  const [kbd, setKbd] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const wanted = dragging ?? hover ?? kbd;
  const hot = wanted && visible.has(wanted) ? wanted : null;
  const nearHot = useMemo(() => nearOf(hot), [nearOf, hot]);
  const finding = matches !== null;
  const labelMatches = finding && matches.size <= LABELLED_MATCHES;

  // Los controles: en el tope no se acerca más, y en reposo no hay qué encuadrar.
  const [edge, setEdge] = useState<"min" | "max" | null>(null);
  const [rest, setRest] = useState(true);
  // La vista con que se reparten los rótulos (qué entra en la ventana y a qué
  // distancia quedan los puntos): en medio de un gesto cambia de a escalones (no
  // por cuadro), así acomodarlos no pasa por React en cada cuadro; al asentarse,
  // toma la vista exacta.
  const [labelView, setLabelView] = useState<View>(HOME);
  const labelK = labelView.k;
  const flags = useRef({ edge: null as "min" | "max" | null, rest: true, last: HOME });
  const settleTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);
  const onViewChange = useCallback((view: View) => {
    const nextEdge = view.k >= ZOOM_MAX - 0.001 ? "max" : view.k <= ZOOM_MIN + 0.001 ? "min" : null;
    const nextRest = isHome(view);
    if (nextEdge !== flags.current.edge) setEdge(nextEdge);
    if (nextRest !== flags.current.rest) setRest(nextRest);
    const last = flags.current.last;
    const jump =
      Math.abs(Math.log(view.k / last.k)) >= LABEL_STEP ||
      Math.abs(view.x - last.x) >= LABEL_PAN ||
      Math.abs(view.y - last.y) >= LABEL_PAN;
    const snap = { ...view };
    // Sin apuro: repartir los rótulos no le roba cuadros al gesto.
    if (jump) startTransition(() => setLabelView(snap));
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(
      () => setLabelView((prev) => (sameView(prev, snap) ? prev : snap)),
      LABEL_SETTLE_MS,
    );
    flags.current = { edge: nextEdge, rest: nextRest, last: jump ? snap : last };
  }, []);

  const swallowClick = useRef(false);
  const viewport = useNetViewport({
    svgRef,
    layerRef,
    size: ready ? world : null,
    reduced,
    swallowClick,
    onChange: onViewChange,
  });

  const refs = useRef(new Map<string, SVGGElement>());
  const tags = useRef(new Map<string, SVGGElement>());
  const lines = useRef(new Map<string, SVGLineElement>());
  const drag = useNodeDrag({
    view: viewport.view,
    size: ready ? world : null,
    positions: pos,
    partsOf: (key) =>
      [refs.current.get(key), tags.current.get(key)].filter((el) => el !== undefined),
    linesOf: (key) => {
      const out: { el: SVGLineElement; end: 1 | 2 }[] = [];
      for (const l of sub) {
        if (l.a !== key && l.b !== key) continue;
        const el = lines.current.get(`${l.a}|${l.b}`);
        if (el) out.push({ el, end: l.a === key ? 1 : 2 });
      }
      return out;
    },
    swallowClick,
    onStart: setDragging,
    onDrop: (key, at) => {
      setDragging(null);
      // Ya está donde lo soltaste: nada se apaga ni viaja.
      quiet.current = true;
      setMoved((prev) => new Map(prev).set(key, { x: at.x / world.width, y: at.y / world.height }));
    },
  });

  /** Encuadrar: la vista al reposo y cada punto a su lugar. */
  const home = (animate: boolean) => {
    setMoved(NO_MOVES);
    viewport.go(HOME, animate);
  };

  // Un pedido de afuera (un tema del abanico, Enter en el buscador): la vista va
  // a esos puntos y la red queda a la vista. Corre después del render, con el
  // dibujo ya reacomodado si además cambió el filtro.
  const latest = useRef({ pos, world, ready, reduced });
  useLayoutEffect(() => {
    latest.current = { pos, world, ready, reduced };
  });
  const frameId = frame?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: corre una vez por pedido (`frame.id`); el resto se lee de `latest`.
  useEffect(() => {
    if (!frame) return;
    const now = latest.current;
    const points = frame.keys.map((key) => now.pos.get(key)).filter((p) => p !== undefined);
    const [only] = points;
    if (!now.ready || !only) return;
    const target =
      points.length === 1
        ? centerOn(
            { ...viewport.view.current, k: Math.max(viewport.view.current.k, LABELS_ZOOM) },
            only,
            now.world,
          )
        : frameView(points, now.world);
    viewport.go(target, frame.animate);
    canvasRef.current?.scrollIntoView?.({
      block: "nearest",
      behavior: frame.animate && !now.reduced ? "smooth" : "auto",
    });
  }, [frameId]);

  // El tejido de la primera visita: una vez por sesión, y nunca con menos movimiento.
  const [weaving, setWeaving] = useState(() => !wasWoven());
  useEffect(() => {
    if (!weaving) return;
    markWoven();
    // Lo último entra diez pasos de escalonado después, con su fundido: recién
    // ahí se saca la clase (sacarla antes cortaría la entrada).
    const el = canvasRef.current;
    const style = el ? getComputedStyle(el) : null;
    const fade = durationFrom(style?.getPropertyValue("--d-fade") ?? "", 200);
    const stagger = durationFrom(style?.getPropertyValue("--stagger") ?? "", 35);
    const timer = window.setTimeout(() => setWeaving(false), fade + 10 * stagger + 100);
    return () => window.clearTimeout(timer);
  }, [weaving]);

  // La única parada de Tab: el elegido si se ve; si no, el primero.
  const stop = selected && visible.has(selected) ? selected : (shown[0]?.key ?? null);

  const onKey = (event: KeyboardEvent, key: string) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(key, null);
      return;
    }
    // Lo que se dispara con el teclado no se anima: la vista salta.
    if (event.key === "+" || event.key === "=" || event.key === "-" || event.key === "_") {
      event.preventDefault();
      const at = pos.get(key);
      const factor = event.key === "+" || event.key === "=" ? ZOOM_STEP : 1 / ZOOM_STEP;
      viewport.zoomBy(factor, at ? toScreen(viewport.view.current, at) : null, false);
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      home(false);
      return;
    }
    if (event.key === "Escape") {
      if (hover === null && kbd === null) return;
      event.preventDefault();
      setHover(null);
      setKbd(null);
      return;
    }
    const at = shown.findIndex((n) => n.key === key);
    const last = shown.length - 1;
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? Math.min(last, at + 1)
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? Math.max(0, at - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (to === null || at === -1) return;
    event.preventDefault();
    const next = shown[to];
    if (next) refs.current.get(next.key)?.focus();
  };

  const onFocus = (event: FocusEvent<SVGGElement>, key: string) => {
    if (key !== selected) onSelect(key);
    if (!focusedByKeyboard(event.currentTarget)) return;
    setKbd(key);
    const at = pos.get(key);
    if (ready && at) viewport.go(reveal(viewport.view.current, at, world, REVEAL_MARGIN), false);
  };

  const narrow = world.width < 420;
  const place = (p: Point | undefined) =>
    p
      ? ({ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)` } as CSSProperties)
      : undefined;

  // El rótulo de cada punto: las primeras palabras del recuerdo. De lo sensible, solo que lo es:
  // su texto se lee al abrirlo.
  const labels = useMemo(
    () =>
      new Map(
        nodes.map((n) => [n.key, n.sensitive ? "Sensible" : nodeLabel(n.text, narrow ? 18 : 26)]),
      ),
    [nodes, narrow],
  );
  // El ancho real de cada rótulo y de cada nombre de isla (se miden una vez
  // dibujados; sin medir, por letras). La barra de abajo, en px del lienzo.
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [names, setNames] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [bar, setBar] = useState<Rect | null>(null);
  // El alto de un renglón de rótulo (la letra chica crece en pantallas grandes).
  const [lineH, setLineH] = useState(18);
  const islandTexts = useRef(new Map<string, SVGTextElement>());
  // Medido con la letra de reserva, un nombre ocupa más de lo que se guardó cuando llega la
  // de la casa, y pisa un punto: se mide de nuevo.
  const [fonts, setFonts] = useState(false);
  useEffect(() => {
    let alive = true;
    document.fonts?.ready
      .then(() => {
        if (alive) setFonts(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: se vuelve a medir cuando cambian los rótulos dibujados.
  useLayoutEffect(() => {
    if (!ready) return;
    const length = (text: SVGTextElement | null | undefined) =>
      text && typeof text.getComputedTextLength === "function" ? text.getComputedTextLength() : 0;
    const next = new Map<string, number>();
    let tallest = 0;
    for (const [key, el] of tags.current) {
      const text = el.querySelector("text");
      const w = length(text);
      if (w > 0) next.set(key, Math.ceil(w));
      if (text && typeof text.getBBox === "function")
        tallest = Math.max(tallest, text.getBBox().height);
    }
    if (tallest > 0) setLineH(Math.max(18, Math.ceil(tallest) + 1));
    const nextNames = new Map<string, number>();
    for (const [name, el] of islandTexts.current) {
      const w = length(el);
      if (w > 0) nextNames.set(name, Math.ceil(w));
    }
    const same = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) =>
      a.size === b.size && [...b].every(([k, w]) => a.get(k) === w);
    setWidths((prev) => (same(prev, next) ? prev : next));
    setNames((prev) => (same(prev, nextNames) ? prev : nextNames));
    const canvas = canvasRef.current;
    const tools = canvas?.querySelector(".y-mem-tools");
    if (canvas && tools) {
      const c = canvas.getBoundingClientRect();
      const t = tools.getBoundingClientRect();
      const r = {
        x0: t.left - c.left,
        y0: t.top - c.top,
        x1: t.right - c.left,
        y1: t.bottom - c.top,
      };
      setBar((prev) => (prev && sameRect(prev, r) ? prev : t.width > 0 ? r : null));
    }
  }, [ready, shown, narrow, groups, world, fonts]);

  const scaleOf = useCallback((key: string) => nodeScale(degree.get(key) ?? 0), [degree]);

  // La ventana a la vista en el mundo escalado (px de pantalla menos la vista),
  // con su borde: lo que no entra entero ahí no se dibuja.
  const view = useMemo<Rect>(() => {
    const { x, y } = labelView;
    const edge = isHome(labelView) ? EDGE_REST : EDGE_ROAM;
    return {
      x0: edge - x,
      y0: edge - y,
      x1: world.width - edge - x,
      y1: world.height - edge - y,
    };
  }, [labelView, world]);

  // Los nombres de las islas: sobre su punto más alto o, si ahí pisa un punto u
  // otro nombre, debajo del más bajo. Contra el borde de la ventana se corre
  // hacia adentro; si no entra en ningún lado (o su isla quedó fuera de la
  // ventana al moverla), no se dibuja.
  const spots = useMemo<Spot[]>(() => {
    const k = labelK;
    // Con más aire que los rótulos (`ISLAND_DOT_AIR`): el nombre no queda pegado a un punto.
    const dots = shown.flatMap((n) => {
      const at = drawn.get(n.key);
      const r = dotRadius(scaleOf(n.key), n.key === selected) + ISLAND_DOT_AIR;
      return at ? [dotRect(at.x * k, at.y * k, r)] : [];
    });
    const wanted = groups.flatMap((g) => {
      const pts = g.keys.flatMap((key) => {
        const p = drawn.get(key);
        return p ? [{ ...p, key }] : [];
      });
      const [first] = pts;
      if (!first) return [];
      const width = names.get(g.name) ?? g.name.length * CHAR_PX;
      const half = width / 2;
      const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length;
      const highest = pts.reduce((a, p) => (p.y < a.y ? p : a), first);
      const lowest = pts.reduce((a, p) => (p.y > a.y ? p : a), first);
      // Lo que ocupa ese punto como obstáculo (su radio y el aire de las islas), más 1 px.
      const reach = (p: { key: string }) =>
        dotRadius(scaleOf(p.key), p.key === selected) + ISLAND_DOT_AIR + 1;
      const above = (p: Point & { key: string }) => p.y - (reach(p) + lineH * 0.3) / k;
      const below = (p: Point & { key: string }) => p.y + (reach(p) + lineH * 0.75) / k;
      // Lo que la ventana a la vista deja para el centro del nombre (del mundo),
      // con su diamante: el nombre no se corta en el borde.
      const x0 = (view.x0 + half + ISLAND_LEAD + 1) / k;
      const x1 = (view.x1 - half - 1) / k;
      const y0 = (view.y0 + Math.round(lineH * 0.75) + 1) / k;
      const y1 = (view.y1 - Math.round(lineH * 0.3) - 1) / k;
      if (x0 > x1 || y0 > y1) return [];
      // Contra el borde, el nombre se corre hacia adentro; si para entrar se
      // alejaría de su isla (la isla quedó fuera de la vista), ahí no va.
      const inView = (x: number, y: number): Point[] => {
        const at = { x: Math.min(x1, Math.max(x0, x)), y: Math.min(y1, Math.max(y0, y)) };
        const far = Math.abs(at.x - x) * k > half + ISLAND_LEAD || Math.abs(at.y - y) * k > lineH;
        return far ? [] : [at];
      };
      return [
        {
          key: g.keys.join(" "),
          name: g.name,
          keys: g.keys,
          size: g.keys.length,
          width,
          // Arriba del punto más alto o debajo del más bajo (justo afuera de su
          // aire), centrado y, si ahí pisa algo, corrido a un lado o al otro. Si no
          // entra, arriba o abajo de cualquiera de sus puntos.
          at: [
            ...[above(highest), below(lowest)].flatMap((y) =>
              [0, -1, 1].flatMap((dir) => inView(cx + (dir * (half + 12)) / k, y)),
            ),
            ...pts.flatMap((p) =>
              [above(p), below(p)].flatMap((y) =>
                [0, -1, 1].flatMap((dir) => inView(p.x + (dir * half) / k, y)),
              ),
            ),
          ],
        },
      ];
    });
    // La barra tampoco: está quieta en el lienzo, así que en el mundo escalado se corre con la vista.
    if (bar) {
      const { x: vx, y: vy } = labelView;
      dots.push({ x0: bar.x0 - vx, y0: bar.y0 - vy, x1: bar.x1 - vx, y1: bar.y1 - vy });
    }
    const at = placeIslands(wanted, dots, k, lineH);
    return wanted.map((w) => {
      const placed = at.get(w.key) ?? null;
      const where = placed ?? w.at[0] ?? { x: 0, y: 0 };
      const spot = {
        key: w.key,
        name: w.name,
        keys: w.keys,
        x: where.x,
        y: where.y,
        width: w.width,
      };
      return {
        ...spot,
        crowded: placed === null || !within(islandRect(spot.x, spot.y, spot.width, k, lineH), view),
      };
    });
  }, [groups, drawn, names, labelK, labelView, shown, selected, scaleOf, view, bar, lineH]);
  // Mirando un vecindario, los nombres de las otras islas se corren: ahí van los rótulos.
  const muted = useCallback(
    (spot: Spot) => hot !== null && !spot.keys.some((k) => k === hot || nearHot.has(k)),
    [hot, nearHot],
  );

  const gapOf = useCallback(
    (key: string) => (key === selected ? 24 : 10 + 6 * scaleOf(key)),
    [selected, scaleOf],
  );
  // Qué rótulos entran y de qué lado, en orden de importancia: el que se mira y
  // sus vecinos, lo buscado, el elegido y el resto (los que se leen de cerca).
  // Ninguno pisa un punto encendido, ni la barra, ni sale de la ventana a la vista.
  const sides = useMemo(() => {
    const order = new Set<string>();
    const push = (key: string | null) => {
      if (key && visible.has(key) && pos.has(key)) order.add(key);
    };
    push(hot);
    for (const key of nearHot) push(key);
    if (matches) for (const n of shown) if (matches.has(n.key)) push(n.key);
    push(selected);
    for (const n of shown) push(n.key);
    const { x: vx, y: vy, k } = labelView;
    const items = [...order].map((key) => {
      const at = pos.get(key) ?? { x: 0, y: 0 };
      return {
        key,
        x: at.x * k,
        y: at.y * k,
        width: widths.get(key) ?? (labels.get(key)?.length ?? 0) * CHAR_PX,
        gap: gapOf(key),
      };
    });
    // Los puntos que se ven plenos: los del vecindario, lo buscado o todos. Los
    // bajados (.3) también se evitan, pero solo si hay otro lugar.
    const lit = (key: string) =>
      key === selected ||
      (hot ? key === hot || nearHot.has(key) : matches ? matches.has(key) : true);
    const dots: DotBox[] = shown.flatMap((n) => {
      const at = pos.get(n.key);
      return at
        ? [
            {
              key: n.key,
              rect: dotRect(at.x * k, at.y * k, dotRadius(scaleOf(n.key), n.key === selected)),
              dim: !lit(n.key),
            },
          ]
        : [];
    });
    // Arriba o abajo prueban lo que se mira y, buscando, lo buscado que se rotula.
    let vertical = hot ? 1 : 0;
    if (!hot && labelMatches) {
      while (vertical < items.length && matches?.has(items[vertical]?.key ?? "")) vertical += 1;
    }
    const obstacles = spots
      .filter((spot) => !muted(spot) && !spot.crowded)
      .map((spot) => islandRect(spot.x, spot.y, spot.width, k, lineH));
    // La barra está quieta en el lienzo: en el mundo escalado se corre con la vista.
    if (bar) obstacles.push({ x0: bar.x0 - vx, y0: bar.y0 - vy, x1: bar.x1 - vx, y1: bar.y1 - vy });
    return placeLabels(items, obstacles, view, {
      keep: hot ? 1 : 0,
      vertical,
      dots,
      height: lineH,
    });
  }, [
    hot,
    nearHot,
    matches,
    labelMatches,
    selected,
    shown,
    visible,
    pos,
    labelView,
    widths,
    spots,
    muted,
    labels,
    gapOf,
    scaleOf,
    bar,
    view,
    lineH,
  ]);
  // El rótulo de lo que se mira va siempre: si no hubo otro lugar y quedó sobre
  // el nombre de una isla, el nombre se corre (lo que se mira gana).
  const hotRect = useMemo<Rect | null>(() => {
    const place = hot ? sides.get(hot) : null;
    const at = hot ? pos.get(hot) : undefined;
    if (!hot || !place || !at) return null;
    const { k } = labelView;
    const width = widths.get(hot) ?? (labels.get(hot)?.length ?? 0) * CHAR_PX;
    return labelRect(
      { key: hot, x: at.x * k, y: at.y * k, width, gap: gapOf(hot) },
      place.side,
      lineH,
      place.dx,
    );
  }, [hot, sides, pos, labelView, widths, labels, gapOf, lineH]);
  const underHot = (spot: Spot) =>
    hotRect !== null && overlaps(hotRect, islandRect(spot.x, spot.y, spot.width, labelK, lineH));

  return (
    <div ref={canvasRef} className={cn("y-mem-canvas", weaving && !reduced && "is-weaving")}>
      {/* biome-ignore lint/a11y/useSemanticElements: el grupo es el propio <svg> de la red; un <fieldset> no puede contener SVG. */}
      <svg
        ref={svgRef}
        className={cn(
          "y-mem-net",
          selected && !hot && !finding && "has-sel",
          moving && "is-moving",
          !rest && "is-roam",
        )}
        role="group"
        aria-label="Red de recuerdos. Elegí un punto para abrirlo."
        onPointerDown={(event: PointerEvent<SVGSVGElement>) => {
          drag.begin(event);
          viewport.handlers.onPointerDown(event);
        }}
        onPointerMove={(event) => {
          drag.move(event);
          viewport.handlers.onPointerMove(event);
        }}
        onPointerUp={(event) => {
          drag.end(event);
          viewport.handlers.onPointerUp(event);
        }}
        onPointerCancel={(event) => {
          drag.cancel(event);
          viewport.handlers.onPointerCancel(event);
        }}
        onClickCapture={(event) => {
          if (!swallowClick.current) return;
          swallowClick.current = false;
          event.stopPropagation();
          event.preventDefault();
        }}
        onDoubleClick={(event) => {
          if (!onNode(event.target)) home(true);
        }}
      >
        <g ref={layerRef} className="y-mem-layer">
          {ready
            ? sub.map((l, i) => {
                const u = drawn.get(l.a);
                const v = drawn.get(l.b);
                if (!u || !v) return null;
                const touches = (key: string | null) =>
                  key !== null && (l.a === key || l.b === key);
                const lit = hot ? touches(hot) : touches(selected);
                const dim = hot
                  ? !touches(hot)
                  : finding && !(matches.has(l.a) && matches.has(l.b));
                return (
                  <line
                    key={`${l.a}|${l.b}`}
                    ref={(el) => {
                      if (el) lines.current.set(`${l.a}|${l.b}`, el);
                      else lines.current.delete(`${l.a}|${l.b}`);
                    }}
                    x1={u.x.toFixed(1)}
                    y1={u.y.toFixed(1)}
                    x2={v.x.toFixed(1)}
                    y2={v.y.toFixed(1)}
                    className={cn(lit && "is-on", dim && "is-dim")}
                    style={{ "--i": i } as CSSProperties}
                  />
                );
              })
            : null}
          <g className="y-mem-islands" aria-hidden>
            {ready
              ? spots.map((spot) => {
                  // El diamante (6 px girado) a `ISLAND_GAP` del texto medido.
                  const dia = -spot.width / 2 - ISLAND_GAP - 3 * Math.SQRT2 - 3;
                  return (
                    <g
                      key={spot.key}
                      className={cn(
                        "y-mem-island",
                        selected && spot.keys.includes(selected) && "is-on",
                        (muted(spot) || spot.crowded || underHot(spot)) && "is-mute",
                      )}
                      style={place(spot)}
                    >
                      <g className="y-mem-fixed">
                        <rect
                          className="y-mem-island-dia"
                          x={dia.toFixed(1)}
                          y={-7}
                          width={6}
                          height={6}
                        />
                        <text
                          ref={(el) => {
                            if (el) islandTexts.current.set(spot.name, el);
                            else islandTexts.current.delete(spot.name);
                          }}
                          textAnchor="middle"
                        >
                          {spot.name}
                        </text>
                      </g>
                    </g>
                  );
                })
              : null}
          </g>
          {ready
            ? nodes.map((n, i) => {
                const on = visible.has(n.key);
                const name = n.sensitive ? `${nodeMeta(n, now)} · Sensible` : n.text;
                const lit = hot
                  ? n.key === hot || nearHot.has(n.key)
                  : !finding || matches.has(n.key);
                return (
                  // biome-ignore lint/a11y/useSemanticElements: un nodo de SVG no puede ser un <button>; es un botón ARIA con teclado.
                  <g
                    key={n.key}
                    ref={(el) => {
                      if (el) refs.current.set(n.key, el);
                      else refs.current.delete(n.key);
                    }}
                    role="button"
                    tabIndex={on && n.key === stop ? 0 : -1}
                    aria-hidden={on ? undefined : true}
                    aria-haspopup="dialog"
                    aria-current={n.key === selected ? "true" : undefined}
                    aria-label={name}
                    data-mem={n.key}
                    className={cn(
                      "y-mem-node",
                      LAYER_NODE_CLASS[n.layer],
                      n.key === selected && "is-sel",
                      near.has(n.key) && "is-rel",
                      n.key === hot && "is-hot",
                      !lit && "is-dim",
                      !on && "is-off",
                    )}
                    style={place(pos.get(n.key) ?? base.get(n.key))}
                    // Apoyar el mouse no enfoca (enfocar elige, y agarrar un punto para
                    // moverlo no tiene que cambiar el elegido): lo enfoca el click.
                    onMouseDown={(event) => {
                      if (event.button === 0) event.preventDefault();
                    }}
                    onClick={(event) => {
                      const el = refs.current.get(n.key);
                      el?.focus({ preventScroll: true });
                      // Con el puntero, el punto viaja a la hoja; con el teclado (`detail` 0), no.
                      const dot = event.detail > 0 ? el?.querySelector(".y-mem-dot") : null;
                      onOpen(n.key, dot ? flightFrom(dot) : null);
                    }}
                    onFocus={(event) => onFocus(event, n.key)}
                    onBlur={() => setKbd(null)}
                    onKeyDown={(event) => onKey(event, n.key)}
                    onPointerEnter={(event) => {
                      // Solo un mouse «pasa por encima»: el dedo y el lápiz tocan.
                      if (event.pointerType === "mouse") setHover(n.key);
                    }}
                    onPointerLeave={() => setHover((prev) => (prev === n.key ? null : prev))}
                  >
                    <title>{name}</title>
                    <g
                      className="y-mem-fixed"
                      style={{ "--s": scaleOf(n.key), "--i": i } as CSSProperties}
                    >
                      <circle className="y-mem-hit" r={22} />
                      <circle className="y-mem-halo" r={15} />
                      <rect className="y-mem-dot" x={-5} y={-5} width={10} height={10} />
                    </g>
                  </g>
                );
              })
            : null}
          {/* Los rótulos van en una capa propia, arriba de todos los puntos: así
              ninguno queda tapado. Son para la vista; el nombre accesible de cada
              punto es el recuerdo entero (de lo sensible, qué es y cuándo). */}
          <g className="y-mem-tags" aria-hidden>
            {ready
              ? shown.map((n) => {
                  const at = pos.get(n.key);
                  if (!at) return null;
                  const full = hot ? n.key === hot : labelMatches && matches.has(n.key);
                  const soft = hot !== null && nearHot.has(n.key);
                  const mute = hot ? !full && !soft : finding && !matches.has(n.key);
                  const spotOf = sides.get(n.key) ?? null;
                  const side = spotOf?.side ?? null;
                  const gap = gapOf(n.key);
                  // Arriba o abajo (solo lo que se mira, si a los costados no entra): centrado.
                  const vertical = side === "above" || side === "below";
                  const lift = gap - LABEL_VERTICAL_TUCK + lineH / 2;
                  return (
                    <g
                      key={n.key}
                      ref={(el) => {
                        if (el) tags.current.set(n.key, el);
                        else tags.current.delete(n.key);
                      }}
                      className={cn(
                        "y-mem-tag",
                        full && "is-full",
                        soft && "is-soft",
                        mute && "is-mute",
                        // No entra sin pisar a otro: no se dibuja.
                        side === null && "is-crowded",
                      )}
                      style={place(at)}
                    >
                      <text
                        className="y-mem-fixed"
                        x={vertical ? (spotOf?.dx ?? 0) : side === "left" ? -gap : gap}
                        y={side === "above" ? -lift : side === "below" ? lift : 0}
                        dy="0.35em"
                        textAnchor={vertical ? "middle" : side === "left" ? "end" : "start"}
                      >
                        {labels.get(n.key)}
                      </text>
                    </g>
                  );
                })
              : null}
          </g>
        </g>
      </svg>
      <NetTools
        edge={edge}
        home={rest && moved.size === 0}
        onZoomIn={(animate) => viewport.zoomBy(ZOOM_STEP, null, animate)}
        onZoomOut={(animate) => viewport.zoomBy(1 / ZOOM_STEP, null, animate)}
        onHome={home}
        search={search}
      />
    </div>
  );
}
