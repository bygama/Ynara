"use client";

import { Icon } from "@ynara/ui";
import type { MouseEvent } from "react";
import { cn } from "@/lib/cn";

/** El atributo que marca el «⋯» de cada fila: adonde vuelve el foco tras fijar. */
export const OPTIONS_ATTRIBUTE = "data-conversation-options";

/**
 * El «⋯» de una fila de conversación: abre su hoja de opciones. Con puntero
 * fino aparece al pasar o al enfocar la fila (`group/row`) y mientras su hoja
 * está abierta; nunca sale del flujo, así Tab lo alcanza y nada salta. Con el
 * dedo se ve siempre. El toque crece con un pseudo-elemento: 44 px con el dedo
 * (las filas miden 44); con puntero fino solo hacia los costados, así no
 * invade las filas de 32 px de arriba y de abajo.
 */
export function RowOptionsButton({
  id,
  title,
  open,
  onOpen,
  className,
}: {
  id: string;
  title: string;
  open: boolean;
  /** `byKeyboard`: se apretó con el teclado (la hoja aparece sin animar). */
  onOpen: (byKeyboard: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={`Opciones de «${title}»`}
      aria-haspopup="dialog"
      aria-expanded={open}
      {...{ [OPTIONS_ATTRIBUTE]: id }}
      // Un clic de teclado (Enter o espacio) llega con `detail` 0.
      onClick={(e: MouseEvent) => onOpen(e.detail === 0)}
      className={cn(
        "relative flex size-6 shrink-0 touch-manipulation items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-ink-soft)] before:absolute before:-inset-x-2.5 before:-inset-y-1 before:content-[''] pointer-coarse:before:-inset-2.5",
        "transition-[opacity,color] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:text-[var(--color-ink)]",
        "pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:aria-expanded:opacity-100",
        className,
      )}
    >
      <Icon name="mas" size={16} />
    </button>
  );
}
