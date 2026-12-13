"use client";

import { type CSSProperties, type KeyboardEvent, useMemo, useRef } from "react";
import { cn } from "@/lib/cn";
import { islands, type LayoutBox, layoutNet, type MemLink, type MemNode } from "../net";
import { LAYER_NODE_CLASS } from "../present";

type Props = {
  /** Los nodos de la red (ya acotados) y sus vínculos. */
  nodes: readonly MemNode[];
  links: readonly MemLink[];
  /** Los que pasan el filtro: el resto se apaga y la red se reacomoda. */
  visible: ReadonlySet<string>;
  selected: string | null;
  box: LayoutBox;
  /** El foco pasó a un punto (con las flechas o con Tab): queda elegido. */
  onSelect: (key: string) => void;
  /** Tocar un punto (o Enter / Espacio): se enciende y abre su hoja. */
  onOpen: (key: string) => void;
};

/**
 * La red que se lee (demo `views.js → memoriaView`): cada punto es un recuerdo y
 * un vínculo une los que hablan de lo mismo o salieron de la misma charla. Cada
 * isla lleva el nombre de su tema. El elegido se vuelve diamante y se encienden
 * sus vínculos. Los puntos se ubican con `transform`, así se reacomodan con el
 * resorte al filtrar (y saltan con menos movimiento).
 *
 * Teclado: la red es una sola parada de Tab (el elegido, o el más nuevo). Las
 * flechas recorren los puntos en el orden de la lista (del más nuevo al más
 * viejo), Inicio y Fin van a los extremos, y Enter o Espacio abren la hoja. El
 * elegido se anuncia con `aria-current`.
 */
export function MemoryNet({ nodes, links, visible, selected, box, onSelect, onOpen }: Props) {
  const filtered = visible.size !== nodes.length;
  const shown = useMemo(() => nodes.filter((n) => visible.has(n.key)), [nodes, visible]);
  const sub = useMemo(
    () => links.filter((l) => visible.has(l.a) && visible.has(l.b)),
    [links, visible],
  );
  const base = useMemo(() => layoutNet(nodes, links, box), [nodes, links, box]);
  const pos = useMemo(
    () => (filtered ? layoutNet(shown, sub, box) : base),
    [filtered, shown, sub, box, base],
  );
  const groups = useMemo(() => islands(shown, sub), [shown, sub]);
  const near = useMemo(() => {
    const out = new Set<string>();
    for (const l of sub) {
      if (l.a === selected) out.add(l.b);
      if (l.b === selected) out.add(l.a);
    }
    return out;
  }, [sub, selected]);

  const refs = useRef(new Map<string, SVGGElement>());
  // La única parada de Tab: el elegido si se ve; si no, el primero.
  const stop = selected && visible.has(selected) ? selected : (shown[0]?.key ?? null);

  const onKey = (event: KeyboardEvent, key: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(key);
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

  return (
    // biome-ignore lint/a11y/useSemanticElements: el grupo es el propio <svg> de la red; un <fieldset> no puede contener SVG.
    <svg
      className={cn("y-mem-net", selected && "has-sel")}
      viewBox={`0 0 ${box.width} ${box.height}`}
      role="group"
      aria-label="Red de recuerdos. Elegí un punto para abrirlo."
    >
      {sub.map((l) => {
        const u = pos.get(l.a);
        const v = pos.get(l.b);
        if (!u || !v) return null;
        return (
          <line
            key={`${l.a}|${l.b}`}
            x1={u.x.toFixed(1)}
            y1={u.y.toFixed(1)}
            x2={v.x.toFixed(1)}
            y2={v.y.toFixed(1)}
            className={cn(selected && (l.a === selected || l.b === selected) && "is-on")}
          />
        );
      })}
      <g className="y-mem-islands" aria-hidden>
        {groups.map((g) => {
          const pts = g.keys.map((k) => pos.get(k)).filter((p) => p !== undefined);
          if (pts.length === 0) return null;
          const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length;
          const x = Math.min(box.width - 40, Math.max(40, cx));
          const y = Math.max(14, Math.min(...pts.map((p) => p.y)) - 20);
          const w = g.name.length * 3.6 + 12;
          return (
            <g
              key={g.keys.join(" ")}
              className={cn("y-mem-island", selected && g.keys.includes(selected) && "is-on")}
            >
              <rect
                className="y-mem-island-dia"
                x={(x - w - 3).toFixed(1)}
                y={(y - 7).toFixed(1)}
                width={6}
                height={6}
              />
              <text x={x.toFixed(1)} y={y.toFixed(1)} textAnchor="middle">
                {g.name}
              </text>
            </g>
          );
        })}
      </g>
      {nodes.map((n) => {
        const on = visible.has(n.key);
        const p = pos.get(n.key) ?? base.get(n.key);
        const style = p
          ? ({ transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)` } as CSSProperties)
          : undefined;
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
            aria-label={n.text}
            data-mem={n.key}
            className={cn(
              "y-mem-node",
              LAYER_NODE_CLASS[n.layer],
              n.key === selected && "is-sel",
              near.has(n.key) && "is-rel",
              !on && "is-off",
            )}
            style={style}
            onClick={() => onOpen(n.key)}
            onFocus={() => {
              if (n.key !== selected) onSelect(n.key);
            }}
            onKeyDown={(event) => onKey(event, n.key)}
          >
            <circle className="y-mem-hit" r={22} />
            <circle className="y-mem-halo" r={15} />
            <rect className="y-mem-dot" x={-5} y={-5} width={10} height={10} />
          </g>
        );
      })}
    </svg>
  );
}
