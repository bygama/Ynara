"use client";

import { Icon } from "@ynara/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { isNavItemActive, NAV_ITEMS } from "./nav-items";

/** Las cinco secciones en el celular: barra flotante, al alcance del pulgar. */
export function BottomBar() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Secciones"
      className="fixed inset-x-4 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-[var(--z-sidebar)] rounded-[22px] bg-[var(--color-glass)] shadow-lifted backdrop-blur-xl desk:hidden"
    >
      <ul className="flex h-16 items-center justify-around px-2">
        {NAV_ITEMS.map((item) => {
          const active = isNavItemActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "text-tab flex h-14 min-w-14 flex-col items-center justify-center gap-0.5",
                  active
                    ? "font-semibold text-[var(--color-accent)]"
                    : "text-[var(--color-ink-soft)]",
                )}
              >
                <Icon name={item.icon} size={24} strokeWidth={2.4} />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
