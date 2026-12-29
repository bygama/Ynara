"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import type { SectionTab } from "./nav-items";

/** Las pantallas de una sección. Son links: cada una tiene su dirección. */
export function SectionTabs({ tabs }: { tabs: readonly SectionTab[] }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Pantallas de la sección"
      className="overflow-x-auto border-b border-[var(--color-border)] scrollbar-none"
    >
      <ul className="flex w-max gap-6">
        {tabs.map((tab) => {
          const active = pathname === tab.href;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "text-body flex h-11 items-center whitespace-nowrap border-b-2 transition-colors duration-[var(--duration-fast)]",
                  active
                    ? "border-[var(--color-accent)] font-semibold text-[var(--color-ink-deep)]"
                    : "border-transparent text-[var(--color-ink-soft)] hover:text-[var(--color-ink)]",
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
