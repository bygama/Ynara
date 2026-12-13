"use client";

import { type CSSProperties, type KeyboardEvent, useRef } from "react";
import { cn } from "@/lib/cn";

export type SegmentedOption<V extends string> = { value: V; label: string };

type Props<V extends string> = {
  /** Nombre del grupo para lectores de pantalla («Tema», «Tamaño de letra»). */
  label: string;
  options: readonly SegmentedOption<V>[];
  value: V;
  onChange: (value: V) => void;
  className?: string;
};

/**
 * Segmentado (demo `.seg`): dos a cuatro opciones excluyentes con un marcador
 * que se desliza con el resorte suave. Es un `radiogroup`: las flechas mueven la
 * elección y solo la opción elegida entra en el orden de tabulación.
 */
export function Segmented<V extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: Props<V>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const found = options.findIndex((o) => o.value === value);
  // Sin opción elegida, el marcador y el foco de tabulación van a la primera.
  const index = Math.max(0, found);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (index + delta + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    groupRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={label}
      className={cn("y-seg", className)}
      style={{ "--i": index, "--n": options.length } as CSSProperties}
    >
      <i className="y-seg-ind" aria-hidden />
      {options.map((option, i) => {
        const checked = option.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: el segmentado es un radiogroup de botones (patrón ARIA), no inputs nativos.
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={i === index ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={onKeyDown}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
