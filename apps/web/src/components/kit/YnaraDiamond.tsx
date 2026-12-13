import { type CSSProperties, forwardRef } from "react";
import { cn } from "@/lib/cn";

/**
 * Estados del diamante (la presencia de Ynara):
 *  - `idle`: respira lento (reposo, donde Ynara espera).
 *  - `rest`: presente pero quieto (el diamante de un mensaje ya escrito).
 *  - `listening`: dos anillos que crecen con la voz (`--level`).
 *  - `thinking`: gira de a un cuarto de vuelta.
 *  - `speaking`: late con la palabra; sin nivel en vivo, late solo.
 */
export type DiamondState = "idle" | "rest" | "listening" | "thinking" | "speaking";

type Props = {
  /** Lado de la caja en px (el núcleo mide el 34 %). Default 28. */
  size?: number;
  state?: DiamondState;
  /** Con `label` se anuncia como imagen; sin él es decorativo. */
  label?: string;
  className?: string;
};

/**
 * El diamante con estados (demo `ui.js → diamond`). Una sola cosa se mueve por
 * estado; el color es el del modo (`--mode-vis`). Con menos movimiento queda
 * quieto (kit.css).
 *
 * El nivel de la voz cambia cuadro a cuadro: no pasa por props ni por estado de
 * React. Se escribe con `setDiamondLevel(ref.current, nivel)`, que toca una
 * variable CSS.
 */
export const YnaraDiamond = forwardRef<HTMLSpanElement, Props>(function YnaraDiamond(
  { size = 28, state = "idle", label, className },
  ref,
) {
  const parts = (
    <>
      <i className="y-diamond-halo" />
      <i className="y-diamond-ring" />
      <i className="y-diamond-ring" />
      <i className="y-diamond-core" />
    </>
  );
  const common = {
    ref,
    className: cn("y-diamond", className),
    "data-state": state,
    style: { "--size": `${size}px` } as CSSProperties,
  };
  return label ? (
    <span {...common} role="img" aria-label={label}>
      {parts}
    </span>
  ) : (
    <span {...common} aria-hidden="true">
      {parts}
    </span>
  );
});

/**
 * Pone el nivel de la voz (0 a 1) en el diamante, sin pasar por React. Con
 * `reduced` (menos movimiento) el nivel queda en 0. `null` vuelve al latido solo.
 */
export function setDiamondLevel(
  el: HTMLElement | null,
  level: number | null,
  { reduced = false }: { reduced?: boolean } = {},
): void {
  if (!el) return;
  if (level === null) {
    delete el.dataset.live;
    el.style.removeProperty("--level");
    return;
  }
  const value = reduced ? 0 : Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  el.dataset.live = "";
  el.style.setProperty("--level", value.toFixed(3));
}
