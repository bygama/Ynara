import type { yours } from "@/content/ynara";
import { coded } from "@/lib/cipher";
import { Tag } from "./Tag";
import "./YoursCross.css";

type Cross = Extract<(typeof yours.items)[number], { cross: unknown }>["cross"];

/** Lo alto de cada barrita del audio, como lo dibuja un mensaje de voz. */
const VOICE = [
  14, 30, 22, 46, 66, 38, 78, 54, 30, 62, 92, 70, 40, 84, 58, 34, 72, 48, 26, 52, 36, 60, 28, 44,
  18, 32, 14,
];

/** Cuánto se tuerce y cuánto se corre cada letra que se cae, siempre igual. */
const tumble = (i: number) =>
  ({
    "--i": i,
    "--turn": `${((i * 47) % 90) - 45}deg`,
    "--off": `${((i * 29) % 11) / 10 - 0.5}em`,
    "--fall": `${1.1 + ((i * 17) % 10) / 12}em`,
  }) as React.CSSProperties;

function Told({ cross }: { cross: Cross }) {
  switch (cross.kind) {
    case "voice":
      return (
        <svg className="cross-voice" viewBox="-62 0 386 100" aria-hidden="true">
          <path d="M-60 27V73A4 4 0 0 0 -54 76L-19 54A4 4 0 0 0 -19 47L-54 24A4 4 0 0 0 -60 27Z" />
          {VOICE.map((tall, i) => (
            <rect
              // biome-ignore lint/suspicious/noArrayIndexKey: el dibujo no cambia
              key={i}
              x={i * 12}
              y={50 - tall / 2}
              width="5"
              height={tall}
              rx="2.5"
              style={{ "--i": i } as React.CSSProperties}
            />
          ))}
        </svg>
      );
    case "some":
    case "file":
      return cross.told.map((line, i) => (
        <span
          key={line}
          data-passes={cross.kind === "file" || cross.kept.some((k) => k === line) || undefined}
          style={{ "--i": i } as React.CSSProperties}
        >
          {line}
        </span>
      ));
    default:
      return cross.told;
  }
}

function Kept({ cross }: { cross: Cross }) {
  switch (cross.kind) {
    case "voice":
      return cross.kept;
    case "some":
      return cross.kept.map((line, i) => (
        <span key={line} style={{ "--i": i } as React.CSSProperties}>
          {line}
        </span>
      ));
    case "file":
      return (
        <>
          <svg
            className="cross-cord"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M0 0C30 8 78 10 100 100" />
          </svg>
          <Tag>
            <p>{cross.kept}</p>
          </Tag>
        </>
      );
    case "gone":
      return Array.from(coded(cross.kept, 1), (char, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: son letras, siempre en el mismo orden
        <i key={i} style={tumble(i)}>
          {char}
        </i>
      ));
    default:
      return null;
  }
}

/**
 * Lo que pasa cuando algo tuyo llega al hilo: de un lado lo que pusiste, del otro lo que quedó.
 * Es siempre el mismo movimiento, y lo que cambia es qué sale: un texto, solo algunos renglones,
 * un archivo en su etiqueta, o nada. Lo que decís va en la misma burbuja que en la charla. Se mueve cuando la punta del hilo toca el rombo (`data-lit`).
 */
export function YoursCross({ cross }: { cross: Cross }) {
  return (
    <div className="cross" data-kind={cross.kind} data-touch="" aria-hidden="true">
      <div className="cross-told">
        <div>
          <Told cross={cross} />
        </div>
      </div>
      <i className="deep-knot" />
      <div className="cross-kept">
        <div>
          <Kept cross={cross} />
        </div>
      </div>
    </div>
  );
}
