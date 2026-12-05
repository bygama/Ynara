"use client";

import { useState } from "react";
import {
  type InstallMode,
  promptInstall,
  selectInstallMode,
  useInstallStore,
} from "./installStore";

type Install = {
  mode: InstallMode;
  /** Lo que hace «Instalar»: abre el cartel del navegador o, en iPhone, los pasos. */
  start: () => void;
  iosHelpOpen: boolean;
  closeIosHelp: () => void;
};

/**
 * Para cualquier botón de «Instalar Ynara». Con `mode` en `none` no hay nada para
 * ofrecer y el botón no se dibuja.
 */
export function useInstall(): Install {
  const mode = useInstallStore(selectInstallMode);
  const [iosHelpOpen, setIosHelpOpen] = useState(false);

  function start() {
    if (mode === "prompt") void promptInstall();
    else if (mode === "ios") setIosHelpOpen(true);
  }

  return { mode, start, iosHelpOpen, closeIosHelp: () => setIosHelpOpen(false) };
}
