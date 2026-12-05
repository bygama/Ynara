"use client";

import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { useInstall } from "../useInstall";
import { IosInstallSheet } from "./IosInstallSheet";

/**
 * Botón discreto «Instalar» para la bienvenida. No se dibuja si Ynara ya está
 * instalada o si este navegador no deja instalarla.
 */
export function InstallButton({ className }: { className?: string }) {
  const install = useInstall();
  if (install.mode === "none") return null;

  return (
    <>
      <Button
        variant="subtle"
        onClick={install.start}
        aria-label="Instalar Ynara"
        // El cartel del navegador tarda un instante en abrir: que el toque se note antes.
        className={cn("active:text-[var(--color-ink)]", className)}
      >
        Instalar
      </Button>
      <IosInstallSheet open={install.iosHelpOpen} onClose={install.closeIosHelp} />
    </>
  );
}
