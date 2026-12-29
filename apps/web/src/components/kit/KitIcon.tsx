import { ICON_SHAPES, type IconName, type IconShape } from "@ynara/ui";

/**
 * Íconos del diseño nuevo que no están en el set de `@ynara/ui`. Misma grilla de
 * 44×44 y mismo trazo (los dibuja la demo, `docs/prototypes/demo/js/ui.js`). El
 * «más» es `nuevo` del set (su `mas` son tres puntos).
 */
const EXTRA_SHAPES = {
  mic: [
    { type: "rect", x: 16, y: 6, w: 12, h: 22, rx: 6 },
    { type: "path", d: "M9 21a13 13 0 0 0 26 0M22 34v6" },
  ],
  micoff: [
    { type: "rect", x: 16, y: 6, w: 12, h: 22, rx: 6 },
    { type: "path", d: "M9 21a13 13 0 0 0 26 0M22 34v6M7 7l30 30" },
  ],
  agenda: [
    { type: "rect", x: 8, y: 10, w: 28, h: 26, rx: 4 },
    { type: "path", d: "M8 18h28M16 6v8M28 6v8" },
  ],
  check: [{ type: "path", d: "M11 23 19 31 33 14" }],
  copiar: [
    { type: "rect", x: 15, y: 15, w: 20, h: 22, rx: 4 },
    { type: "path", d: "M11 28V11a4 4 0 0 1 4-4h14" },
  ],
  editar: [
    { type: "path", d: "M8 36l3-10L29 8l7 7-18 18-10 3Z" },
    { type: "path", d: "M25 12l7 7" },
  ],
  borrar: [{ type: "path", d: "M9 13h26M17 13V8h10v5M13 13l2 24h14l2-24" }],
  deshacer: [
    { type: "path", d: "M15 10 7 18l8 8" },
    { type: "path", d: "M7 18h18a10 10 0 0 1 0 20h-6" },
  ],
  sol: [
    { type: "circle", cx: 22, cy: 22, r: 7 },
    {
      type: "path",
      d: "M22 5v5M22 34v5M5 22h5M34 22h5M10 10l3.5 3.5M30.5 30.5 34 34M10 34l3.5-3.5M30.5 13.5 34 10",
    },
  ],
  luna: [{ type: "path", d: "M34 26A14 14 0 0 1 18 10a14 14 0 1 0 16 16Z" }],
  teclado: [
    { type: "rect", x: 5, y: 12, w: 34, h: 20, rx: 4 },
    { type: "path", d: "M12 19h2M19 19h2M26 19h2M32 19h1M13 26h18" },
  ],
  play: [{ type: "path", d: "M15 9v26l20-13Z" }],
  util: [
    {
      type: "path",
      d: "M8 20h7v17H8zM15 21l6-13c3 0 5 2 4 6l-1 5h9c2 0 3 2 3 4l-3 11c-.5 2-2 3-4 3H15",
    },
  ],
  noutil: [
    {
      type: "path",
      d: "M8 7h7v17H8zM15 23l6 13c3 0 5-2 4-6l-1-5h9c2 0 3-2 3-4L33 10c-.5-2-2-3-4-3H15",
    },
  ],
  ajustes: [
    { type: "path", d: "M8 14h14M30 14h6M8 30h6M22 30h14" },
    { type: "circle", cx: 26, cy: 14, r: 4 },
    { type: "circle", cx: 18, cy: 30, r: 4 },
  ],
  descargar: [{ type: "path", d: "M22 7v20M13 19l9 9 9-9M8 36h28" }],
  pausa: [{ type: "path", d: "M15 10v24M29 10v24" }],
  flecha: [{ type: "path", d: "M10 22h24M25 12l10 10-10 10" }],
  // Ver lo escrito (la contraseña): el ojo, y tachado para volver a ocultarlo.
  ojo: [
    { type: "path", d: "M5 22c4-8 10-12 17-12s13 4 17 12c-4 8-10 12-17 12S9 30 5 22Z" },
    { type: "circle", cx: 22, cy: 22, r: 5 },
  ],
  ojono: [
    { type: "path", d: "M5 22c4-8 10-12 17-12s13 4 17 12c-4 8-10 12-17 12S9 30 5 22Z" },
    { type: "circle", cx: 22, cy: 22, r: 5 },
    { type: "path", d: "M8 8l28 28" },
  ],
  // Leer las respuestas en voz alta: el parlante con sus ondas, y tachado si no lee.
  parlante: [
    { type: "path", d: "M7 17h7l10-8v26l-10-8H7Z" },
    { type: "path", d: "M29 16a8 8 0 0 1 0 12M33 11a15 15 0 0 1 0 22" },
  ],
  parlanteoff: [
    { type: "path", d: "M7 17h7l10-8v26l-10-8H7Z" },
    { type: "path", d: "M30 17l9 10M39 17l-9 10" },
  ],
  // Las conversaciones de antes (el riel del Chat): un reloj que vuelve atrás.
  historial: [
    { type: "path", d: "M9.5 26A13 13 0 1 0 12 14" },
    { type: "path", d: "M10 7v7h7M22 15v8l5 3" },
  ],
} as const satisfies Record<string, readonly IconShape[]>;

export type KitIconName = IconName | keyof typeof EXTRA_SHAPES;

const SHAPES: Record<KitIconName, readonly IconShape[]> = { ...ICON_SHAPES, ...EXTRA_SHAPES };

/** Todos los nombres, para el sandbox y los tests. */
export const KIT_ICON_NAMES = Object.keys(SHAPES) as KitIconName[];

function renderShape(shape: IconShape, key: number) {
  // El trazo no escala con el viewBox: 1,5 px reales a cualquier tamaño.
  const vectorEffect = "non-scaling-stroke";
  switch (shape.type) {
    case "circle":
      return (
        <circle key={key} vectorEffect={vectorEffect} cx={shape.cx} cy={shape.cy} r={shape.r} />
      );
    case "rect":
      return (
        <rect
          key={key}
          vectorEffect={vectorEffect}
          x={shape.x}
          y={shape.y}
          width={shape.w}
          height={shape.h}
          rx={shape.rx}
          transform={
            shape.rotate !== undefined
              ? `rotate(${shape.rotate} ${shape.x + shape.w / 2} ${shape.y + shape.h / 2})`
              : undefined
          }
        />
      );
    case "path":
      return <path key={key} vectorEffect={vectorEffect} d={shape.d} />;
    default: {
      const _exhaustive: never = shape;
      return _exhaustive;
    }
  }
}

type Props = {
  name: KitIconName;
  /** Lado en px. Default 20. */
  size?: number;
  /** Trazo en px reales. Default 1,5 (DESIGN.md: junto a texto regular). */
  strokeWidth?: number;
  className?: string;
  /** Con `title` el ícono se anuncia; sin él es decorativo (`aria-hidden`). */
  title?: string;
};

/**
 * Ícono del diseño nuevo: el set de marca de `@ynara/ui` más los utilitarios de
 * la demo (micrófono, agenda, tilde, copiar, editar, borrar, deshacer, sol, luna,
 * teclado, ajustes, descargar, pausa, flecha…). Contorno por defecto; la sección
 * activa lo rellena por CSS (`fill`).
 */
export function KitIcon({ name, size = 20, strokeWidth = 1.5, className, title }: Props) {
  const decorative = title === undefined;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : title}
      focusable={false}
    >
      {SHAPES[name].map(renderShape)}
    </svg>
  );
}
