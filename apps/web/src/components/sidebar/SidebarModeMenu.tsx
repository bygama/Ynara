"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Diamond } from "@/components/ui/Diamond";
import { MODE_BY_ID, MODES } from "@/components/ui/modes";
import { useActiveMode } from "@/hooks/useActiveMode";
import { cn } from "@/lib/cn";
import { useActiveModeStore } from "@/stores/mode";
import { SIDEBAR_ROW, SIDEBAR_ROW_ACTIVE, SIDEBAR_SLOT, sidebarLabel } from "./styles";

/**
 * Selector compacto del modo: un renglón con el modo activo (diamante teñido +
 * nombre) que abre un menú con los cinco, nacido desde el renglón hacia arriba.
 * Elegir fija el modo global (`useActiveModeStore`), igual que el `ModeSheet`.
 *
 * El menú siempre está montado y cambia por transición de opacidad y escala
 * (interrumpible), no por keyframes. Teclado: flechas, Inicio/Fin, Escape
 * devuelve el foco al renglón; Tab o un clic afuera lo cierran.
 */
export function SidebarModeMenu({ rail }: { rail: boolean }) {
  const activeMode = useActiveMode();
  const setMode = useActiveModeStore((s) => s.setMode);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const mode = MODE_BY_ID[activeMode];

  // Al abrir, el foco va al modo activo; un clic fuera del menú lo cierra.
  useEffect(() => {
    if (!open) return;
    const current = MODES.findIndex((m) => m.id === activeMode);
    itemRefs.current[current]?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, activeMode]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => items[(i + items.length) % items.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusAt(index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusAt(index - 1);
        break;
      case "Home":
        event.preventDefault();
        focusAt(0);
        break;
      case "End":
        event.preventDefault();
        focusAt(items.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Modo ${mode.label}. Cambiar de modo`}
        title={rail ? `Modo ${mode.label}` : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          SIDEBAR_ROW,
          "w-full text-[var(--color-ink-soft)]",
          open && "bg-[var(--color-fill-hover)] text-[var(--color-ink)]",
        )}
      >
        <span aria-hidden className={SIDEBAR_SLOT}>
          <Diamond size={8} color={mode.markVar} />
        </span>
        <span className={cn(sidebarLabel, "truncate")}>{mode.label}</span>
      </button>

      <div
        id={menuId}
        role="menu"
        aria-label="Modo"
        inert={!open}
        aria-hidden={!open || undefined}
        onKeyDown={onMenuKeyDown}
        className={cn(
          // Alineado con el renglón: el `p-1` del menú compensa el `-left-1`, así
          // los diamantes quedan en la misma columna que el del renglón.
          "absolute bottom-full -left-1 z-10 mb-1 flex origin-bottom-left flex-col rounded-[var(--radius-md)] bg-[var(--color-bg)] p-1 shadow-lifted [html.theme-dark_&]:ring-1 [html.theme-dark_&]:ring-[var(--color-border)]",
          rail ? "w-48" : "right-0",
          "transition-[opacity,transform,visibility] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]",
          open ? "visible scale-100 opacity-100" : "invisible scale-[0.96] opacity-0",
        )}
      >
        {MODES.map((m, i) => {
          const on = m.id === activeMode;
          return (
            <button
              key={m.id}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              tabIndex={-1}
              onClick={() => {
                setMode(m.id);
                close(true);
              }}
              className={cn(
                SIDEBAR_ROW,
                "w-full",
                on ? SIDEBAR_ROW_ACTIVE : "text-[var(--color-ink-soft)]",
              )}
            >
              <span aria-hidden className={SIDEBAR_SLOT}>
                <Diamond size={8} color={m.markVar} />
              </span>
              <span className="truncate">{m.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
