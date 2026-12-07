"use client";

import { IosInstallSheet } from "@/features/install/components/IosInstallSheet";
import { useInstall } from "@/features/install/useInstall";
import { ChevronRight, SettingsGroup, SettingsRow } from "./settings-rows";

/**
 * Grupo «Este dispositivo» de Vos: instalar Ynara acá. No aparece si ya está
 * instalada o si este navegador no deja instalarla.
 */
export function InstallAppGroup() {
  const install = useInstall();
  if (install.mode === "none") return null;

  return (
    <SettingsGroup label="Este dispositivo">
      <SettingsRow
        first
        as="button"
        title="Instalar Ynara"
        sub="Con su propio ícono, sin la barra del navegador."
        onClick={install.start}
        action={<ChevronRight />}
      />
      <IosInstallSheet open={install.iosHelpOpen} onClose={install.closeIosHelp} />
    </SettingsGroup>
  );
}
