import type { MemoryLayer } from "@ynara/shared-schemas";
import { LAYER_NODE_CLASS } from "../present";

/** Dónde cae cada vecino alrededor del centro (140, 44), en una caja de 280 × 88. */
const SPOTS: readonly { x: number; y: number }[] = [
  { x: 58, y: 18 },
  { x: 226, y: 16 },
  { x: 204, y: 74 },
  { x: 30, y: 66 },
];

/**
 * La red de un recuerdo, en chico: el diamante al centro (el que llega volando desde la red
 * grande) y un punto por cada vecino, con la forma de su capa. Decorativa.
 */
export function MiniNet({ layers }: { layers: readonly MemoryLayer[] }) {
  const spots = SPOTS.slice(0, layers.length);
  return (
    <div className="y-mem-mini" aria-hidden>
      <svg viewBox="0 0 280 88" aria-hidden="true">
        {spots.map(({ x, y }) => (
          <line key={`l${x}`} x1={140} y1={44} x2={x} y2={y} />
        ))}
        {spots.map(({ x, y }, i) => (
          <circle
            key={`c${x}`}
            cx={x}
            cy={y}
            r={5}
            className={LAYER_NODE_CLASS[layers[i] ?? "semantic"]}
          />
        ))}
      </svg>
      <i className="y-mem-mark is-fact" />
    </div>
  );
}
