export type Spot = readonly [x: number, y: number];

const PARTS = 44;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Cómo cae un cabo suelto: para dónde sale, cuánto termina doblando y cuánto ondea, en radianes. */
export type Limp = { start: number; droop: number; sway: number; waves: number; length: number };

/**
 * Un cabo suelto, atado en `from` y con la otra punta libre. Con `pull` en 0 cae flojo, como lo
 * describe `limp`; en 1 está tirante hasta `to`. Se tensa desde la punta, que es de donde se tira,
 * y pasado de 1 se estira un poco de más. Devuelve el dibujo y dónde quedó la punta.
 */
export function cord(from: Spot, to: Spot, limp: Limp, pull: number) {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const straight = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const held = clamp(pull);
  const step = mix(limp.length, far, held) / PARTS;
  const points: [number, number][] = [[from[0], from[1]]];
  let [x, y] = from;
  for (let i = 1; i <= PARTS; i++) {
    const s = i / PARTS;
    const loose =
      limp.start + limp.droop * s * s + limp.sway * Math.sin(s * limp.waves) * (0.35 + s);
    const tight = clamp(held * 1.7 - 0.7 * (1 - s));
    const heading = mix(loose, straight, tight * tight * (3 - 2 * tight));
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
    points.push([x, y]);
  }
  // Lo que le falta para llegar justo, repartido a lo largo.
  const reach = held * held;
  const dx = (to[0] - x) * reach + (to[0] - from[0]) * Math.max(0, pull - 1);
  const dy = (to[1] - y) * reach + (to[1] - from[1]) * Math.max(0, pull - 1);
  const spots = points.map(([px, py], i) => {
    const s = i / PARTS;
    return `${(px + dx * s).toFixed(1)} ${(py + dy * s).toFixed(1)}`;
  });
  return { d: `M${spots.join("L")}`, tip: [x + dx, y + dy] as Spot };
}
