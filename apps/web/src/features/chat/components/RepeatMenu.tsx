"use client";

import { Icon } from "@ynara/ui";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { REPEAT_VARIANTS, type RepeatVariant } from "../repeatVariants";
import { TEXT_ACTION } from "./textAction";

type Props = {
  /** Repite la última respuesta con la variante elegida. */
  onPick: (variant: RepeatVariant) => void;
  /** Hay otro envío o una toma de voz en curso. */
  disabled: boolean;
};

const ITEMS = Object.entries(REPEAT_VARIANTS) as [RepeatVariant, { label: string }][];

/** El campo de escritura, adonde va el foco después de elegir. */
const COMPOSER_FIELD = 'textarea[aria-label="Escribí tu mensaje"]';

/**
 * Junto a «Repetir», un chevron que abre «Más corta» y «Más detallada». El
 * menú nace del botón (escala .96 y opacidad, hacia arriba: debajo está el
 * campo de escritura) y es un menú de verdad: el foco entra al primer ítem,
 * las flechas lo mueven, Escape lo cierra y devuelve el foco al chevron, y un
 * toque afuera o el Tab lo cierran. Con movimiento reducido nace solo con
 * el fundido, sin escala.
 *
 * Al elegir, el foco va al campo de escritura: el pie de esta respuesta (y
 * con él el chevron) se va con ella, y el foco no puede caer al `<body>`.
 */
export function RepeatMenu({ onPick, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const reduced = useReducedMotion();

  // Al abrir, el foco al primer ítem; un toque afuera cierra.
  useEffect(() => {
    if (!open) return undefined;
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Si se deshabilita con el menú abierto (empezó otro envío), se cierra.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <span className="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Repetir de otra forma"
        className={cn(TEXT_ACTION, "-ml-2 w-11 justify-center px-0 [@media(pointer:fine)]:w-8")}
      >
        <Icon name="chevron" size={14} />
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Repetir"
          onKeyDown={onKeyDown}
          className={cn(
            "absolute bottom-full left-0 z-10 mb-1 flex min-w-40 flex-col rounded-[var(--radius-md)] bg-[var(--color-bg)] py-1 elev-3",
            "origin-bottom-left transition-[opacity,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] starting:opacity-0",
            !reduced && "starting:scale-[0.96]",
          )}
        >
          {ITEMS.map(([variant, { label }]) => (
            <button
              key={variant}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                onPick(variant);
                requestAnimationFrame(() =>
                  document.querySelector<HTMLTextAreaElement>(COMPOSER_FIELD)?.focus(),
                );
              }}
              className="flex h-11 touch-manipulation items-center px-4 text-left text-body-sm text-[var(--color-ink)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-soft)] focus-visible:bg-[var(--color-bg-soft)] [@media(pointer:fine)]:h-8"
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
