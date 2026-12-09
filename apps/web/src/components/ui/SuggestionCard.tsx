import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";
import { Diamond } from "./Diamond";
import { MODE_BY_ID, type ModeId } from "./modes";

type Props = {
  /** null/undefined → acento neutro (sugerencia transversal, sin modo). */
  modeId?: ModeId | null;
  title: string;
  subtitle?: string;
  /** Con handler es un botón accionable (grid); sin handler, ítem display (`<li>`). */
  onClick?: () => void;
  /** En la variante lista (`<li>`), la vuelve una fila clickeable (abre un chat). */
  onSelect?: () => void;
  /** Solo aplica a la variante accionable. */
  disabled?: boolean;
  /** Índice para el stagger de entrada (§8.2). Solo variante display. */
  staggerIndex?: number;
  className?: string;
};

/**
 * Sugerencia tintada por modo (DESIGN.md §3.5/§11). Dos variantes según el
 * uso: con `onClick` es un botón accionable (grid de recomendaciones); sin
 * handler es un ítem display-only (`<li>`, lista "Ynara sugiere" de Hoy).
 * Unificadas acá al deduplicar la copia divergente de `features/today`.
 */
export function SuggestionCard({
  modeId,
  title,
  subtitle,
  onClick,
  onSelect,
  disabled = false,
  staggerIndex,
  className,
}: Props) {
  const mode = modeId ? MODE_BY_ID[modeId] : null;
  const accentColor = mode ? mode.tintVar : "var(--color-border-strong)";

  if (!onClick) {
    // Contenido de la fila: el diamante del modo (la marca chica, que lee
    // >=3:1 en los dos temas) a la altura del título, y título/subtítulo. El
    // modo tiñe solo el diamante (DESIGN.md §2.3), nunca una barra lateral.
    const markColor = mode ? mode.markVar : "var(--color-border-strong)";
    const rowContent = (
      <>
        <span className="flex h-6 w-4 shrink-0 items-center justify-center">
          <Diamond size={8} color={markColor} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-body font-semibold text-[var(--color-ink-deep)]">{title}</span>
          {subtitle ? (
            <span className="text-body-sm text-[var(--color-ink-soft)]">{subtitle}</span>
          ) : null}
        </span>
      </>
    );
    return (
      // Fila des-encajonada (§12): sin caja, separada por el hairline del `<ul>`
      // padre (`divide-y`). Con `onSelect` la fila se vuelve clickeable (abre un
      // chat): en hover gana el relleno de fila y al apretar se encoge apenas.
      <li
        className="anim-stagger-up"
        style={{ "--stagger-index": Math.min(staggerIndex ?? 0, 5) } as CSSProperties}
      >
        {onSelect ? (
          <button
            type="button"
            onClick={onSelect}
            className={cn(
              "flex min-h-[44px] w-full items-start gap-3 rounded-[var(--radius-md)] px-2 py-3.5 text-left transition-[background-color,transform] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:bg-[var(--color-fill-hover)] active:scale-[0.97]",
              className,
            )}
          >
            {rowContent}
          </button>
        ) : (
          <div className={cn("flex min-h-[44px] items-start gap-3 px-2 py-3.5", className)}>
            {rowContent}
          </div>
        )}
      </li>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group relative flex w-full flex-col gap-3 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg)] p-5 text-left transition-[transform,border-color] duration-[var(--duration-base)] ease-[var(--ease-out-soft)] disabled:cursor-not-allowed disabled:opacity-50",
        !disabled &&
          // Borde y no sombra (una superficie lleva una de las dos): al pasar, el
          // borde se marca y la card sube 1 px.
          "hover:-translate-y-[1px] hover:border-[var(--color-border-strong)]",
        className,
      )}
    >
      {/* Tint sutil arriba — barra de 3px con el color plano del modo (§3.5) */}
      <span
        aria-hidden
        className="absolute inset-x-0 top-0 h-[3px]"
        style={{ backgroundColor: accentColor }}
      />
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className="h-2 w-2 rounded-[var(--radius-pill)]"
          style={{ backgroundColor: accentColor }}
        />
        {mode ? (
          <span className="text-caption text-[var(--color-ink-soft)]">{mode.label}</span>
        ) : null}
      </span>
      <span className="text-subtitle text-[var(--color-ink)]">{title}</span>
      {subtitle ? (
        <span className="text-body-sm text-[var(--color-ink-soft)]">{subtitle}</span>
      ) : null}
    </button>
  );
}
