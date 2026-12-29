"use client";

import { type PointerEvent, useEffect, useRef, useState } from "react";
import { fmtInt } from "@/lib/time";

type Point = { date: string; value: number };

type Props = {
  /** Un punto por día, del más viejo al más nuevo. El último es hoy. */
  points: readonly Point[];
  /** Qué se cuenta, para el lector de pantalla: «Charlas por día». */
  label: string;
  format?: (value: number) => string;
};

const HEIGHT = 184;
const BASE = 150;
const TOP = 30;
const SIDE = 18;
/** Hasta acá entra el valor de cada día escrito encima. */
const MAX_LABELED = 10;
/** Ancho de una cifra del texto chico, con aire. */
const CHAR_WIDTH = 8;
const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** `2026-06-19` (o un ISO entero) → `19/06`, texto a texto para no correr el huso. */
function shortDay(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

function weekday(date: string): string {
  return WEEKDAYS[new Date(`${date.slice(0, 10)}T00:00:00Z`).getUTCDay()] ?? "";
}

/**
 * El hilo de los días: una línea con un nodo por día y un diamante en hoy. Con pocos días
 * cada nodo lleva su valor; con muchos se marcan el pico y hoy, y al pasar por encima se
 * lee cualquiera. Mide su ancho para que el texto no se deforme.
 */
export function DayLine({ points, label, format = fmtInt }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const last = points.length - 1;
  if (last < 1) return null;
  // Al pasar a un período más corto, el día elegido puede no existir más.
  const hover = picked !== null && picked <= last ? picked : null;

  const max = Math.max(...points.map((p) => p.value));
  const peak = points.findIndex((p) => p.value === max);
  const many = points.length > MAX_LABELED;
  const step = (width - SIDE * 2) / last;
  // Con montos y pantalla angosta los textos se pisan aunque sean pocos días.
  const longest = Math.max(...points.map((p) => format(p.value).length));
  const dense = many || longest * CHAR_WIDTH > step;
  const x = (i: number) => SIDE + i * step;
  const y = (value: number) => BASE - 8 - (max === 0 ? 0 : (value / max) * (BASE - 8 - TOP));

  // Con muchos días, el valor va arriba de lo más alto que tiene cerca, o la línea lo cruza.
  const reach = dense ? Math.ceil((longest * CHAR_WIDTH) / step) : 0;
  const labelY = (i: number) =>
    Math.min(...points.slice(Math.max(0, i - reach), i + reach + 1).map((p) => y(p.value))) - 14;

  const total = points.reduce((sum, p) => sum + p.value, 0);
  const summary = many
    ? `${label}: ${format(total)} en ${points.length} días. El día con más, el ${shortDay(points[peak]?.date ?? "")}, con ${format(max)}. Hoy, ${format(points[last]?.value ?? 0)}.`
    : `${label}: ${points.map((p, i) => `${i === last ? "hoy" : weekday(p.date)} ${format(p.value)}`).join(", ")}.`;

  // Los valores escritos: todos, o solo lo que se mira, el pico y hoy.
  const written = new Set(
    hover !== null && dense ? [hover] : dense ? (max === 0 ? [] : [peak, last]) : points.keys(),
  );
  if (dense && hover === null && (last - peak) * step < longest * CHAR_WIDTH * 1.5 && peak !== last)
    written.delete(last);
  const tickEvery = many ? Math.ceil(56 / Math.max(step, 0.1)) : 1;

  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    const index = Math.round((event.clientX - left - SIDE) / step);
    setHover(Math.min(last, Math.max(0, index)));
  };

  return (
    <div ref={ref} className="relative" style={{ height: HEIGHT }}>
      {width > 0 ? (
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={summary}
          className="text-body-sm block overflow-visible tabular-nums"
          onPointerDown={dense ? onMove : undefined}
          onPointerMove={dense ? onMove : undefined}
          onPointerLeave={(event) => {
            // Con el dedo, el valor tocado queda a la vista.
            if (event.pointerType === "mouse") setHover(null);
          }}
        >
          <line x1={0} x2={width} y1={BASE} y2={BASE} stroke="var(--color-border)" />
          <polyline
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")}
          />
          {points.map((p, i) => {
            const shown = written.has(i);
            const tick = hover === null || !many ? (last - i) % tickEvery === 0 : i === hover;
            return (
              <g key={p.date}>
                {i === last ? (
                  <rect
                    x={x(i) - 6}
                    y={y(p.value) - 6}
                    width={12}
                    height={12}
                    rx={3}
                    transform={`rotate(45 ${x(i)} ${y(p.value)})`}
                    fill="var(--color-accent)"
                  />
                ) : !many || shown ? (
                  <circle
                    cx={x(i)}
                    cy={y(p.value)}
                    r={5}
                    fill="var(--color-bg-canvas)"
                    stroke="var(--color-accent)"
                    strokeWidth={2}
                  />
                ) : null}
                {shown ? (
                  <text
                    x={x(i)}
                    y={labelY(i)}
                    textAnchor={dense && i === last ? "end" : dense && i < 2 ? "start" : "middle"}
                    fill="var(--color-ink)"
                  >
                    {format(p.value)}
                  </text>
                ) : null}
                {tick ? (
                  <text
                    x={x(i)}
                    y={174}
                    textAnchor={many && i === last ? "end" : many && i < 2 ? "start" : "middle"}
                    fill="var(--color-ink-soft)"
                  >
                    {i === last ? "hoy" : many ? shortDay(p.date) : weekday(p.date)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {many ? (
        // En un div: `sr-only` no achica una tabla y dejaría scroll vacío.
        <div className="sr-only">
          <table className="tabular-nums">
            <caption>{label}</caption>
            <tbody>
              {points.map((p) => (
                <tr key={p.date}>
                  <th scope="row">{shortDay(p.date)}</th>
                  <td>{format(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
