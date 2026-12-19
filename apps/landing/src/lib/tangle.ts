/**
 * El hilo enredado, y cómo se va poniendo tirante. Está hecho como haría una persona con un hilo:
 * avanza y en cada tramo dobla un poco, así las vueltas salen redondas.
 */

const loop = (radius: number, degrees: number) =>
  [(Math.PI * radius * Math.abs(degrees)) / 180, degrees] as const;

/** Cuánto avanza y cuánto dobla en cada tramo, en medidas del dibujo y grados. Tres vueltas. */
const BENDS = [
  [60, 0],
  [230, -78],
  [170, 0],
  loop(100, -360),
  [230, 24],
  loop(76, -360),
  [210, 44],
  [330, 120],
  loop(92, 360),
  [330, -110],
  [40, 0],
] as const;

/** Cada cuánto hay un punto, y a cuántos puntos a la redonda se reparte cada doblez. */
const STEP = 6;
const SPREAD = 8;
/** Cuánto más ancho que redondo queda. */
const STRETCH = 1.22;

const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * Arma el enredo para que empiece en 0 y termine `tall` más abajo, en la misma vertical. Lo que
 * devuelve da el dibujo según cuánto le quede de flojo: 1 es enredado del todo y 0, derecho. Se
 * tensa desde abajo, que es de donde se tira.
 */
export function createTangle(tall: number) {
  const bends = BENDS.flatMap(([length, degrees]) => {
    const count = Math.round(length / STEP);
    return Array<number>(count).fill((degrees * Math.PI) / 180 / count);
  });
  let heading = Math.PI / 2;
  let x = 0;
  let y = 0;
  const raw: [x: number, y: number][] = [[0, 0]];
  for (let i = 0; i < bends.length; i++) {
    let sum = 0;
    let all = 0;
    for (let j = -SPREAD; j <= SPREAD; j++) {
      const weight = Math.exp((-j * j) / 24);
      sum += (bends[i + j] ?? 0) * weight;
      all += weight;
    }
    heading += sum / all;
    x += Math.cos(heading) * STEP;
    y += Math.sin(heading) * STEP;
    raw.push([x, y]);
  }
  const last = raw.length - 1;
  const points = raw.map(([px, py], i) => {
    const t = i / last;
    return { t, x: (px - x * ease(t)) * STRETCH, y: py + (tall - y) * ease(t) };
  });
  const reach = Math.max(...points.map((point) => point.x));

  /** `left` y `top` dicen dónde arranca, `unit` cuánto mide cada medida y `room` cuánto lugar hay. */
  return (slack: number, left: number, top: number, unit: number, room: number) => {
    const fit = Math.min(1, room / reach);
    return points
      .map((point) => {
        const loose = ease(Math.min(1, Math.max(0, slack * 1.9 - 0.9 * point.t)));
        const px = left + point.x * fit * loose * unit;
        const py = top + (tall * point.t * (1 - loose) + point.y * loose) * unit;
        return `L${px.toFixed(1)} ${py.toFixed(1)}`;
      })
      .join("");
  };
}
