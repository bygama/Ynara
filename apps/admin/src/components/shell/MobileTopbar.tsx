"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { YnaraWordmark } from "@/components/ui/YnaraWordmark";
import { useThemeStore } from "@/stores/theme";
import { AccountMenu } from "./AccountMenu";

/** El logo y la cuenta arriba de todo en el celular, donde no hay rail. */
export function MobileTopbar() {
  // El server no conoce el tema guardado: recién montado se elige el logo de Noche.
  const dark = useThemeStore((s) => s.theme === "dark");
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <header className="flex items-center justify-between px-4 pt-4 desk:hidden">
      <Link href="/" aria-label="Ynara, ir al inicio" className="py-2">
        <YnaraWordmark height={27} variant={mounted && dark ? "mono-light" : "color"} />
      </Link>
      <AccountMenu placement="bottom" />
    </header>
  );
}
