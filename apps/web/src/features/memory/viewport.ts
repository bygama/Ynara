import type { Point } from "./net";

/**
 * La matemática del lienzo de la red (mover, acercar, encuadrar), pura y sin DOM.
 *
 * El «mundo» es la caja donde `layoutNet` ubica los puntos, en px (0…ancho,
 * 0…alto). La vista dice cómo se ve: un punto del mundo `p` cae en pantalla en
 * `p * k + (x, y)`. En reposo (`HOME`) el mundo ocupa la caja exacta.
 */
export type View = { x: number; y: number; k: number };
export type Size = { width: number; height: number };

export const HOME: View = { x: 0, y: 0, k: 1 };

export const ZOOM_MIN = 0.6;
export const ZOOM_MAX = 3;
/** Un paso de los botones y del teclado (`+` / `-`). */
export const ZOOM_STEP = 1.4;
/** Desde acá se leen los rótulos de todos los puntos. */
export const LABELS_ZOOM = 1.6;
/** Cuánto puede entrar el borde del mundo en la caja al moverlo (la red no se pierde). */
const PAN_SLACK = 0.4;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const clampZoom = (k: number) => clamp(k, ZOOM_MIN, ZOOM_MAX);

/** Dos vistas que se ven igual (el redondeo de un gesto no cuenta). */
export function sameView(a: View, b: View): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.k - b.k) < 0.001;
}

export const isHome = (view: View) => sameView(view, HOME);

/** Un punto de la caja (px desde su esquina) en coordenadas del mundo. */
export function toWorld(view: View, point: Point): Point {
  return { x: (point.x - view.x) / view.k, y: (point.y - view.y) / view.k };
}

/** Un punto del mundo en px de la caja. */
export function toScreen(view: View, point: Point): Point {
  return { x: point.x * view.k + view.x, y: point.y * view.k + view.y };
}

/**
 * Limita el zoom y el paneo: el mundo puede correrse hasta dejar un 40 % de la
 * caja vacío de cada lado, nunca más. Así siempre queda red a la vista.
 */
export function clampView(view: View, size: Size): View {
  const k = clampZoom(view.k);
  const axis = (at: number, length: number) => {
    const slack = length * PAN_SLACK;
    return clamp(at, length * (1 - k) - slack, slack);
  };
  return { x: axis(view.x, size.width), y: axis(view.y, size.height), k };
}

/** Acerca o aleja hasta `k` dejando quieto lo que está bajo `anchor` (px de la caja). */
export function zoomAt(view: View, anchor: Point, k: number, size: Size): View {
  const next = clampZoom(k);
  const world = toWorld(view, anchor);
  return clampView({ x: anchor.x - world.x * next, y: anchor.y - world.y * next, k: next }, size);
}

export function panBy(view: View, dx: number, dy: number, size: Size): View {
  return clampView({ x: view.x + dx, y: view.y + dy, k: view.k }, size);
}

/** Lleva un punto del mundo al centro de la caja, sin cambiar el zoom. */
export function centerOn(view: View, world: Point, size: Size): View {
  return clampView(
    { x: size.width / 2 - world.x * view.k, y: size.height / 2 - world.y * view.k, k: view.k },
    size,
  );
}

/**
 * El paneo mínimo para que un punto del mundo quede a la vista, con `margin` px
 * de aire. Si ya se ve, devuelve la misma vista (el teclado no mueve de más).
 */
export function reveal(view: View, world: Point, size: Size, margin: number): View {
  const at = toScreen(view, world);
  const mx = Math.min(margin, size.width / 2);
  const my = Math.min(margin, size.height / 2);
  const dx = at.x < mx ? mx - at.x : at.x > size.width - mx ? size.width - mx - at.x : 0;
  const dy = at.y < my ? my - at.y : at.y > size.height - my ? size.height - my - at.y : 0;
  if (dx === 0 && dy === 0) return view;
  return clampView({ x: view.x + dx, y: view.y + dy, k: view.k }, size);
}

/**
 * Encuadra un grupo de puntos del mundo (una isla): centrado y tan cerca como
 * entre con `pad` px de aire, entre el reposo y `maxZoom`. Sin puntos, el reposo.
 */
export function frame(
  points: readonly Point[],
  size: Size,
  { pad = 72, maxZoom = 2 }: { pad?: number; maxZoom?: number } = {},
): View {
  if (points.length === 0) return HOME;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const fit = Math.min(
    (size.width - 2 * pad) / Math.max(1, x1 - x0),
    (size.height - 2 * pad) / Math.max(1, y1 - y0),
  );
  const k = clamp(fit, 1, maxZoom);
  return clampView(
    { x: size.width / 2 - ((x0 + x1) / 2) * k, y: size.height / 2 - ((y0 + y1) / 2) * k, k },
    size,
  );
}

/**
 * El factor de zoom de un tick de rueda (con Ctrl o ⌘) o de un pellizco del
 * trackpad, que llega como rueda con `ctrlKey`. `deltaMode` 1 son líneas.
 */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-clamp(px, -240, 240) * 0.0024);
}

/**
 * Un cuadro de pellizco: dos dedos pasan de (`a0`, `b0`) a (`a1`, `b1`), en px
 * de la caja. El zoom sigue a la distancia y lo que estaba entre los dedos se
 * queda entre los dedos.
 */
export function pinch(view: View, a0: Point, b0: Point, a1: Point, b1: Point, size: Size): View {
  const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y) || 1;
  const d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y) || 1;
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const k = clampZoom((view.k * d1) / d0);
  const world = toWorld(view, m0);
  return clampView({ x: m1.x - world.x * k, y: m1.y - world.y * k, k }, size);
}

/**
 * Un cuadro entre dos vistas, con `t` ya pasado por la curva (0…1, puede pasarse
 * apenas). El zoom se interpola en escala geométrica y el centro de la caja viaja
 * derecho por el mundo: así un acercamiento no «barre» de costado.
 */
export function mix(from: View, to: View, t: number, size: Size): View {
  if (t <= 0) return from;
  const k = from.k * (to.k / from.k) ** t;
  const mid = { x: size.width / 2, y: size.height / 2 };
  const c0 = toWorld(from, mid);
  const c1 = toWorld(to, mid);
  const cx = c0.x + (c1.x - c0.x) * t;
  const cy = c0.y + (c1.y - c0.y) * t;
  return { x: mid.x - cx * k, y: mid.y - cy * k, k };
}

/** Curva de salida de la casa, por si el token no es un `linear()`. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Convierte el valor de un token de resorte (`linear(0, 0.008 1.7%, …, 1)`) en una
 * función: el movimiento hecho en JS usa la misma curva que el CSS. Con cualquier
 * otro valor (un `cubic-bezier` de respaldo, vacío en los tests) cae a `ease-out`.
 */
export function easingFrom(value: string): (t: number) => number {
  const body = /^linear\((.+)\)$/s.exec(value.trim())?.[1];
  if (!body) return easeOut;
  const stops: { at: number | null; v: number }[] = [];
  for (const part of body.split(",")) {
    const [v, at] = part.trim().split(/\s+/);
    const progress = Number(v);
    if (!Number.isFinite(progress)) return easeOut;
    stops.push({ v: progress, at: at?.endsWith("%") ? Number.parseFloat(at) / 100 : null });
  }
  if (stops.length < 2) return easeOut;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (first && first.at === null) first.at = 0;
  if (last && last.at === null) last.at = 1;
  // Los puntos sin posición se reparten entre sus vecinos (como en CSS).
  for (let i = 1; i < stops.length - 1; i++) {
    const stop = stops[i];
    if (!stop || stop.at !== null) continue;
    let j = i;
    while (stops[j]?.at === null) j++;
    const from = stops[i - 1]?.at ?? 0;
    const to = stops[j]?.at ?? 1;
    for (let n = i; n < j; n++) {
      const s = stops[n];
      if (s) s.at = from + ((to - from) * (n - i + 1)) / (j - i + 1);
    }
  }
  return (t: number) => {
    if (t <= 0) return first?.v ?? 0;
    if (t >= 1) return last?.v ?? 1;
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1];
      const b = stops[i];
      if (!a || !b || a.at === null || b.at === null || t > b.at) continue;
      const span = b.at - a.at;
      return span <= 0 ? b.v : a.v + ((b.v - a.v) * (t - a.at)) / span;
    }
    return last?.v ?? 1;
  };
}

/** `450ms` o `.45s` (el valor de un token de duración) en milisegundos. */
export function durationFrom(value: string, fallback: number): number {
  const match = /^([\d.]+)(ms|s)$/.exec(value.trim());
  if (!match) return fallback;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return fallback;
  return match[2] === "s" ? n * 1000 : n;
}
