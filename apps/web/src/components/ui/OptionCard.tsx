import type { ReactNode } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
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
       * Lo elegido no se marca solo con el anillo: el relleno toma un poco del color de
       * selección y a la derecha aparece el tilde (forma, no solo color: se lee también
       * en alto contraste y con colores forzados).
       */
      className={cn(
        "relative w-full rounded-[var(--radius-md)] p-4 text-left transition-[transform,background-color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50",
        selected
          ? "bg-[color-mix(in_srgb,var(--color-selected-ring)_8%,var(--color-bg))] text-[var(--color-ink-deep)] shadow-[inset_0_0_0_2px_var(--color-selected-ring)]"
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
        <SelectedCheck selected={selected} />
      </div>
    </button>
  );
}

/**
 * El tilde de una opción: un círculo vacío en reposo y, elegida, lleno del color de
 * selección con el tilde adentro. Decorativo: el estado lo dice `aria-pressed`.
 */
export function SelectedCheck({ selected, className }: { selected: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-[var(--radius-pill)] border-[1.5px] transition-[background-color,border-color] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]",
        selected
          ? "border-[var(--color-selected-ring)] bg-[var(--color-selected-ring)] text-[var(--color-bg)]"
          : "border-[var(--color-border-strong)]",
        className,
      )}
    >
      {selected ? <KitIcon name="check" size={12} strokeWidth={4} /> : null}
    </span>
  );
}
