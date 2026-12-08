import { Icon } from "@ynara/ui";
import Link from "next/link";
import { cn } from "@/lib/cn";

/**
 * Barra de búsqueda del timeline. No es un input real: es un link con forma de
 * campo que lleva a la vista de Búsqueda (`/buscar`, C3), donde sí se tipea. Así
 * el timeline no carga el estado del buscador y el foco/teclado viven en un solo
 * lugar. Tap target ≥44px (DESIGN §12).
 */
export function MemorySearchLink({ className }: { className?: string }) {
  return (
    <Link
      href="/buscar"
      className={cn(
        // Card del nivel 2 (paridad con el buscador real de /buscar): sólida,
        // con sombra y sin borde; responde al tacto como las cards (`.lift`).
        "lift flex min-h-[44px] items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-4 py-2.5 text-left",
        className,
      )}
    >
      <Icon name="buscar" size={20} className="shrink-0 text-[var(--color-ink-soft)]" />
      <span className="text-body text-[var(--color-ink-soft)]">Buscar en tu memoria…</span>
    </Link>
  );
}
