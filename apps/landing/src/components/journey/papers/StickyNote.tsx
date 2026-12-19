import "./StickyNote.css";

type Props = {
  lines: readonly string[];
  color?: "yellow" | "pink" | "green";
  /** Distingue el dibujo de una nota del de otra del mismo color. */
  name?: string;
  /** El renglón que ya está tachado. */
  crossed?: string;
};

/** Nota autoadhesiva escrita con fibrón, con la punta de abajo un poco levantada. */
export function StickyNote({ lines, color = "yellow", name = color, crossed }: Props) {
  const paper = `sticky-note-${name}`;
  return (
    <div className="sticky-note" data-color={color}>
      <svg viewBox="0 0 236 236" aria-hidden="true">
        <defs>
          <linearGradient id={paper} x1="0" y1="0" x2="0.25" y2="1">
            <stop offset="0" stopColor="var(--note-mid)" />
            <stop offset="0.13" stopColor="var(--note-light)" />
            <stop offset="0.7" stopColor="var(--note-mid)" />
            <stop offset="1" stopColor="var(--note-dark)" />
          </linearGradient>
        </defs>
        <path
          d="M2 2H234L233 214Q232 229 218 230Q150 236 92 232Q40 229 3 234Z"
          fill={`url(#${paper})`}
        />
        <path d="M233 206Q226 222 196 231L218 230Q232 229 233 214Z" fill="#fff" opacity="0.35" />
      </svg>
      <p>
        {lines.map((line) => (
          <span key={line}>{line === crossed ? <s>{line}</s> : line}</span>
        ))}
      </p>
    </div>
  );
}
