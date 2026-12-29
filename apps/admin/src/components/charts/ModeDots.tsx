import type { CSSProperties } from "react";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { fmtInt } from "@/lib/time";

type Props = {
  data: readonly { mode: ModeId; value: number | null }[];
  format?: (value: number) => string;
  /** Qué se lee cuando de un modo no hay dato (`null`), que no es lo mismo que cero. */
  empty?: string;
};

/** Un modo por fila, de mayor a menor: el largo del hilo es la cantidad. */
export function ModeDots({ data, format = fmtInt, empty = "sin datos" }: Props) {
  const rows = [...data].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const max = Math.max(1, ...rows.map((r) => r.value ?? 0));
  return (
    <ul className="flex flex-col gap-2 tabular-nums">
      {rows.map(({ mode, value }) => (
        <li key={mode} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-3">
          <span className="text-[var(--color-ink)]">{MODE_BY_ID[mode].label}</span>
          <span
            aria-hidden
            className="relative mr-1.5 h-6"
            style={{ "--w": `${((value ?? 0) * 100) / max}%` } as CSSProperties}
          >
            <span className="absolute left-0 top-[11px] h-0.5 w-[var(--w)] bg-[var(--color-border-strong)]" />
            <span
              className="absolute left-[var(--w)] top-1.5 h-3 w-3 -translate-x-1/2 rounded-full"
              style={{ backgroundColor: MODE_BY_ID[mode].tintVar }}
            />
          </span>
          <span className="min-w-8 text-right text-[var(--color-ink-deep)]">
            {value === null ? empty : format(value)}
          </span>
        </li>
      ))}
    </ul>
  );
}
