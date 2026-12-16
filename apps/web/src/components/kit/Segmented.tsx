"use client";

import { type CSSProperties, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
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
 *
 * El marcador mide la opción elegida: cuando las opciones no entran del mismo
 * ancho (en el celular, «Costumbres» al lado de «Todo»), las columnas quedan
 * desparejas y un marcador de `100% / n` se salía de la palabra.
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
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const buttons = () => group.querySelectorAll<HTMLButtonElement>(":scope > button");
    const measure = () => {
      const button = buttons()[index];
      // Sin layout (jsdom), queda el reparto parejo del CSS.
      if (!button?.offsetWidth) return;
      const next = { x: button.offsetLeft, w: button.offsetWidth };
      setBox((prev) => (prev && prev.x === next.x && prev.w === next.w ? prev : next));
    };
    measure();
    // Al cargar la letra o cambiar el ancho, las columnas se reparten de nuevo.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    // El grupo cambia de ancho si cambian las opciones; cada opción, si carga la letra.
    ro?.observe(group);
    for (const button of buttons()) ro?.observe(button);
    return () => ro?.disconnect();
  }, [index]);

  const style = {
    "--i": index,
    "--n": options.length,
    ...(box ? { "--x": `${box.x}px`, "--w": `${box.w}px` } : {}),
  } as CSSProperties;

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
      style={style}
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
