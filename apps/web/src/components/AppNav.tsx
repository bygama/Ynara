"use client";

import { Icon } from "@ynara/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { isNavItemCurrent, NAV_ITEMS } from "./nav-items";

/**
 * Navegación principal del app shell, en dos chrome por breakpoint
 * (DESIGN.md §7, build-plan §3.1):
 *  - `MobileTabBar` (`<lg`): bottom-tab bar, hermano en flujo del `<main>`
 *    del shell (no fixed) — se ancla abajo en la columna de altura fija sin
 *    tapar el contenido (importa para el composer del chat).
 *  - `SidebarNav` (`lg+`): barra lateral, en `./sidebar/SidebarNav.tsx`.
 *
 * Se monta uno por breakpoint con `display:none` (`hidden` / `lg:hidden`):
 * el oculto sale del árbol de accesibilidad, así no hay landmark
 * "Navegación principal" duplicado.
 */

export function MobileTabBar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegación principal"
      className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-bg)]/85 backdrop-blur-md lg:hidden"
    >
      <ul className="mx-auto flex max-w-[640px] items-stretch justify-around px-2 pb-[env(safe-area-inset-bottom)]">
        {NAV_ITEMS.map((item) => {
          const active = isNavItemCurrent(pathname, item);
          return (
            <li key={item.id} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-[var(--radius-md)] py-1 transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]",
                  active
                    ? "text-[var(--color-ink)]"
                    : "text-[var(--color-ink-soft)] hover:text-[var(--color-ink)]",
                )}
              >
                <Icon name={item.icon} size={24} strokeWidth={active ? 2.6 : 2.2} />
                {/* La letra chica de la escala (14 px, DESIGN.md §3) en 400: la
                    pestaña activa no cambia de peso (no corre el ancho). Los 12 px
                    de antes no eran de la escala. Con `py-1` la pestaña sigue en
                    56 px de alto: toque de sobra sin agrandar la barra. */}
                <span className="text-body-sm">{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
