import type { yours } from "@/content/ynara";
import { coded } from "@/lib/cipher";
import { cn } from "@/lib/cn";
import "./YoursCross.css";

type Cross = typeof yours.band | Extract<(typeof yours.items)[number], { cross: unknown }>["cross"];

/** Lo alto de cada barrita del audio, como lo dibuja un mensaje de voz. */
const VOICE = [
  14, 30, 22, 46, 66, 38, 78, 54, 30, 62, 92, 70, 40, 84, 58, 34, 72, 48, 26, 52, 36, 60, 28, 44,
  18, 32, 14,
];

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
      return cross.told.map((line) => (
        <span key={line} data-passes={cross.kept.some((k) => k === line) || undefined}>
          {line}
        </span>
      ));
    case "app":
      return (
        <>
          <b>{cross.title}</b>
          {cross.rows.map((row) => (
            <span key={row}>{row}</span>
          ))}
        </>
      );
    default:
      return cross.told;
  }
}

function Kept({ cross }: { cross: Exclude<Cross, { kind: "app" }> }) {
  switch (cross.kind) {
    case "code":
      return coded(cross.told);
    case "some":
      return cross.kept.map((line) => <span key={line}>{line}</span>);
    default:
      return cross.kept;
  }
}

/**
 * Lo que pasa cuando algo tuyo llega al hilo: de un lado lo que pusiste, del otro lo que quedó, con
 * un rótulo arriba cuando no se explica solo. Lo que decís va en la misma burbuja que en la charla.
 * Lo último no cruza nada: son los dos botones de la app, y la frase ocupa el otro lado.
 * Se mueve cuando la punta del hilo toca el rombo (`data-lit`); a la franja (`own`) se lo pone el
 * hilo mismo, que la cruza.
 */
export function YoursCross({
  cross,
  className,
  own = false,
}: {
  cross: Cross;
  className?: string;
  own?: boolean;
}) {
  const tags = "tags" in cross ? cross.tags : undefined;
  return (
    <div
      className={cn("cross", className)}
      data-kind={cross.kind}
      data-tagged={tags && ""}
      data-touch={own ? undefined : ""}
      aria-hidden="true"
    >
      <div className="cross-told">
        {tags && <span className="cross-tag">{tags.told}</span>}
        <div>
          <Told cross={cross} />
        </div>
      </div>
      <i className="deep-knot" />
      {cross.kind !== "app" && (
        <div className="cross-kept">
          {tags && <span className="cross-tag">{tags.kept}</span>}
          <div>
            <Kept cross={cross} />
          </div>
        </div>
      )}
    </div>
  );
}
