import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

type Props = {
  title: ReactNode;
  hint?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  /** Slot a la izquierda (icono, ModeChip, etc.) */
  leading?: ReactNode;
  className?: string;
};

export function OptionCard({
  title,
  hint,
  selected = false,
  disabled = false,
  onClick,
  leading,
  className,
}: Props) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      /*
       * Una opción es un control dentro de un paso, no una card: va rellena
       * con la superficie suave, sin borde ni sombra (sombra o borde, nunca los
       * dos, y nunca una card dentro de la card del paso). Hover: relleno un
       * escalón más firme. Seleccionada: superficie elevada y un anillo
       * interior de 2 px del color de selección (`selected-ring`: azul en
       * claro, celeste en Noche), sin sombra. El anillo es inset: no mueve el
       * layout. Apretar la encoge apenas (`scale(.97)`).
       */
      className={cn(
        "relative w-full rounded-[var(--radius-md)] p-4 text-left transition-[transform,background-color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50",
        selected
          ? "bg-[var(--color-bg)] text-[var(--color-ink-deep)] shadow-[inset_0_0_0_2px_var(--color-selected-ring)]"
          : "bg-[var(--color-bg-soft)] text-[var(--color-ink)] hover:bg-[var(--color-fill-selected)]",
        className,
      )}
    >
      {/* gap items-center (no items-start) para opciones de 1 línea como las
          de Mood; los hints multi-línea quedan bien por el flex-col interno. */}
      <div className="relative flex items-center gap-3">
        {leading ? <span className="shrink-0">{leading}</span> : null}
        <span className="flex flex-1 flex-col">
          <span className="text-body font-semibold text-[var(--color-ink-deep)]">{title}</span>
          {hint ? <span className="text-body-sm text-[var(--color-ink-soft)]">{hint}</span> : null}
        </span>
      </div>
    </button>
  );
}
