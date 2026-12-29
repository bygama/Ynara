"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLogout } from "@/features/auth/hooks/useLogout";
import { cn } from "@/lib/cn";
import { useAdminStore } from "@/stores/admin";
import { applyThemeClass, useThemeStore } from "@/stores/theme";

type Props = {
  /** Hacia dónde abre: al pie del rail va para arriba; en el celular, para abajo. */
  placement: "top" | "bottom";
};

/**
 * La cuenta del panel: quién entró, el tema y cerrar sesión. Se cierra con Escape (y
 * devuelve el foco), al elegir, al tocar afuera o al salir con Tab.
 */
export function AccountMenu({ placement }: Props) {
  const name = useAdminStore((s) => s.displayName).trim() || "Tu cuenta";
  const dark = useThemeStore((s) => s.theme === "dark");
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const { logout } = useLogout();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // Tocar afuera o salir con Tab.
    const onOutside = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("focusin", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("focusin", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const top = placement === "top";

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label={`${name}: tema y cerrar sesión`}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "text-body-sm flex min-h-11 items-center gap-2 rounded-[var(--radius-pill)] text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--color-ink)]",
          top && "w-full p-2",
        )}
      >
        <span
          aria-hidden
          className="text-heading grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--color-bg)] text-[var(--color-ink-deep)] shadow-soft"
        >
          {name.charAt(0).toUpperCase()}
        </span>
        {top ? <span className="min-w-0 truncate">{name}</span> : null}
      </button>

      {open ? (
        <div
          className={cn(
            "anim-fade-in absolute z-[var(--z-topbar)] w-[200px] rounded-[var(--radius-ctl)] bg-[var(--color-bg)] p-2 shadow-lifted",
            top ? "bottom-[calc(100%+0.5rem)] left-0" : "right-0 top-[calc(100%+0.5rem)]",
          )}
        >
          <MenuButton
            onClick={() => {
              toggleTheme();
              applyThemeClass({ theme: dark ? "light" : "dark" });
            }}
          >
            {dark ? "Pasar a Marfil" : "Pasar a Noche"}
          </MenuButton>
          <MenuButton
            onClick={() => {
              setOpen(false);
              void logout();
            }}
          >
            Cerrar sesión
          </MenuButton>
        </div>
      ) : null}
    </div>
  );
}

function MenuButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-body flex min-h-11 w-full items-center rounded-[var(--radius-md)] px-3 text-left text-[var(--color-ink)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--color-bg-soft)]"
    >
      {children}
    </button>
  );
}
