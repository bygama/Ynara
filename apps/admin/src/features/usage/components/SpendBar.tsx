import { cn } from "@/lib/cn";

type Props = {
  /** Porcentaje del ancho; se topea entre 0 y 100. */
  pct: number;
  over?: boolean;
  className?: string;
};

/**
 * Barra plana de gasto. Es decorativa: el valor va siempre en texto al lado. Un gasto
 * mayor que cero ocupa al menos 2px, para que no parezca que no hubo.
 */
export function SpendBar({ pct, over = false, className }: Props) {
  return (
    <div
      aria-hidden
      className={cn(
        "h-2 w-full overflow-hidden rounded-[var(--radius-pill)] bg-[var(--color-bg-soft)]",
        className,
      )}
    >
      <div
        className="h-full rounded-[var(--radius-pill)]"
        style={{
          width: `${Math.min(100, Math.max(0, pct))}%`,
          minWidth: pct > 0 ? 2 : 0,
          backgroundColor: over ? "var(--color-error)" : "var(--color-azul)",
        }}
      />
    </div>
  );
}
