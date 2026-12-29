"use client";

import { Icon } from "@ynara/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { YnaraWordmark } from "@/components/ui/YnaraWordmark";
import { cn } from "@/lib/cn";
import { AccountMenu } from "./AccountMenu";
import { isNavItemActive, NAV_ITEMS } from "./nav-items";

/** Rail del marco: el logo, las cinco secciones y la cuenta al pie. */
export function Rail() {
  const pathname = usePathname();

  return (
    <div className="sticky top-[30px] flex h-[calc(100dvh-60px)] flex-col gap-3.5">
      <Link
        href="/"
        aria-label="Ynara, ir al inicio"
        className="surface-isotipo flex h-[72px] shrink-0 items-center rounded-[var(--radius-pill)] px-6"
      >
        <YnaraWordmark height={31} variant="mono-light" />
      </Link>
      <nav
        aria-label="Secciones"
        className="rounded-[var(--radius-xl)] bg-[var(--color-bg)] p-2 shadow-soft"
      >
        <ul className="flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const active = isNavItemActive(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "text-body flex h-11 items-center gap-2 rounded-[var(--radius-pill)] px-4 transition-colors duration-[var(--duration-fast)]",
                    active
                      ? "surface-brand font-semibold"
                      : "text-[var(--color-ink-soft)] hover:bg-[var(--color-bg-soft)] hover:text-[var(--color-ink)]",
                  )}
                >
                  <Icon name={item.icon} size={22} strokeWidth={2.4} />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="mt-auto">
        <AccountMenu placement="top" />
      </div>
    </div>
  );
}
