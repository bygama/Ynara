"use client";

import { type KeyboardEvent, type ReactNode, useRef } from "react";
import { cn } from "@/lib/cn";
import { KitIcon } from "./KitIcon";

export type ChipProps = { children: ReactNode; disabled?: boolean; className?: string } & (
  | {
      onClick: () => void;
      /** Prendido o apagado. Sin esto, el chip es una acción. */
      pressed?: boolean;
      onRemove?: undefined;
      removeLabel?: undefined;
    }
  | {
      /** Suma el botón para sacarlo. `removeLabel` es su nombre: «Quitar Estudio». */
      onRemove: () => void;
      removeLabel: string;
      onClick?: undefined;
      pressed?: undefined;
    }
);

/** Un chip suelto (`.y-chip`): una acción, algo que se prende o un dato que se puede quitar. */
export function Chip({
  children,
  onClick,
  pressed,
  disabled,
  onRemove,
  removeLabel,
  className,
}: ChipProps) {
  if (onRemove) {
    return (
      <span className={cn("y-chip is-removable", className)}>
        {children}
        <button
          type="button"
          className="y-chip-x"
          aria-label={removeLabel}
          disabled={disabled}
          onClick={onRemove}
        >
          <KitIcon name="cerrar" size={16} />
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cn("y-chip", className)}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export type ChipOption<V extends string> = { value: V; label: ReactNode; disabled?: boolean };

export type ChipGroupProps<V extends string> = {
  /** Nombre del grupo. Adentro de un `Field group` no hace falta: usa `aria-labelledby`. */
  label?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  options: readonly ChipOption<V>[];
  className?: string;
} & (
  | { multiple?: false; value: V | null; onChange: (value: V) => void }
  | { multiple: true; value: readonly V[]; onChange: (value: V[]) => void }
);

const STEP: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/**
 * Elegir con chips. De a uno es un `radiogroup`: una sola parada de Tab y las flechas
 * eligen. De a varios, cada chip es una casilla con su tilde: se ve que se pueden sumar.
 */
export function ChipGroup<V extends string>(props: ChipGroupProps<V>) {
  const { label, options, className } = props;
  const ref = useRef<HTMLDivElement>(null);
  const shared = {
    ref,
    "aria-label": label,
    "aria-labelledby": label ? undefined : props["aria-labelledby"],
    "aria-describedby": props["aria-describedby"],
    className: cn("y-chips", className),
  };

  if (props.multiple) {
    const { value, onChange } = props;
    return (
      // biome-ignore lint/a11y/useSemanticElements: el nombre visible lo pone el campo que lo contiene, no una <legend>.
      <div
        // react-doctor-disable-next-line react-doctor/prefer-tag-over-role
        role="group"
        {...shared}
      >
        {options.map((o) => {
          const checked = value.includes(o.value);
          return (
            // biome-ignore lint/a11y/useSemanticElements: un chip con su tilde; el <input> no lleva contenido.
            <button
              key={o.value}
              type="button"
              role="checkbox"
              aria-checked={checked}
              disabled={o.disabled}
              className="y-chip is-many"
              onClick={() =>
                onChange(
                  // En el orden de las opciones, no en el que se tocaron.
                  options
                    .map((x) => x.value)
                    .filter((v) => (v === o.value ? !checked : value.includes(v))),
                )
              }
            >
              <span className="y-chip-tick" aria-hidden>
                <KitIcon name="check" size={12} strokeWidth={2} />
              </span>
              {o.label}
            </button>
          );
        })}
      </div>
    );
  }

  const { value, onChange } = props;
  const enabled = options.filter((o) => !o.disabled);
  const stop = enabled.some((o) => o.value === value) ? value : enabled[0]?.value;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = enabled.findIndex((o) => o.value === event.currentTarget.dataset.value);
    const step = STEP[event.key];
    const next =
      step !== undefined
        ? enabled[(at + step + enabled.length) % enabled.length]
        : event.key === "Home"
          ? enabled[0]
          : event.key === "End"
            ? enabled[enabled.length - 1]
            : undefined;
    if (!next) return;
    event.preventDefault();
    onChange(next.value);
    ref.current?.querySelectorAll<HTMLElement>("[role=radio]")[options.indexOf(next)]?.focus();
  };
  return (
    <div role="radiogroup" {...shared}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: es un radiogroup de botones (patrón ARIA), como el segmentado.
        <button
          key={o.value}
          type="button"
          role="radio"
          data-value={o.value}
          aria-checked={o.value === value}
          tabIndex={o.value === stop ? 0 : -1}
          disabled={o.disabled}
          className="y-chip"
          onClick={() => onChange(o.value)}
          onKeyDown={onKeyDown}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
