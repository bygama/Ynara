import "./NotebookSheet.css";

type Props = {
  /** Distingue los dibujos de una hoja de los de otra. */
  name: string;
  title: string;
  lines: readonly string[];
  reminder: string;
};

// El borde izquierdo quedó mordido de arrancar la hoja del espiral.
const TORN_SHEET =
  "M14 4 22 10 28 2 38 9 46 3H350V437H10Q18 424 9 414Q1 404 12 394Q20 384 10 374Q2 364 12 354Q21 344 10 334Q2 324 12 314Q20 304 10 294Q1 284 12 274Q20 264 10 254Q2 244 12 234Q20 224 10 214Q2 204 12 194Q20 184 10 174Q2 164 12 154Q21 144 10 134Q2 124 12 114Q20 104 10 94Q2 84 12 74Q20 64 10 54Q2 44 12 34Q18 20 14 4Z";

/** Hoja cuadriculada, arrancada del cuaderno. */
export function NotebookSheet({ name, title, lines, reminder }: Props) {
  const paper = `sheet-${name}-paper`;
  const grid = `sheet-${name}-grid`;
  return (
    <div className="notebook-sheet">
      <svg viewBox="0 0 350 440" aria-hidden="true">
        <defs>
          <linearGradient id={paper} x1="0" x2="1">
            <stop offset="0" stopColor="#f4f3ee" />
            <stop offset="0.12" stopColor="#fff" />
            <stop offset="1" stopColor="#f8f7f3" />
          </linearGradient>
          <pattern id={grid} width="22" height="22" patternUnits="userSpaceOnUse">
            <path d="M22 0H0V22" fill="none" stroke="#b9cbe6" />
          </pattern>
        </defs>
        <path d={TORN_SHEET} fill={`url(#${paper})`} />
        <path d={TORN_SHEET} fill={`url(#${grid})`} />
        <path
          d="M53 133C110 127 180 129 256 130M64 139C120 133 190 134 240 136"
          fill="none"
          stroke="#c43d3d"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
      <b>{title}</b>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <em>{reminder}</em>
    </div>
  );
}
