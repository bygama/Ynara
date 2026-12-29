"use client";

import { useEffect, useState } from "react";
import { useInstallStore } from "./installStore";
import { useInstall } from "./useInstall";

/** Ya se ofreció instalarla en este dispositivo: haya dicho que sí, que no o nada. */
export const INSTALL_OFFER_KEY = "ynara.install.offer";

function wasOffered(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_OFFER_KEY) !== null;
  } catch {
    // Sin dónde recordar el «no», mejor no ofrecer que insistir en cada carga.
    return true;
  }
}

function rememberOffered(): void {
  try {
    window.localStorage.setItem(INSTALL_OFFER_KEY, "1");
  } catch {
    // Sin almacenamiento `wasOffered` ya dijo que no se ofrezca.
  }
}

/**
 * La propuesta de instalar Ynara, una sola vez por dispositivo. `moment` es el momento en
 * que tiene sentido (se creó el primer recordatorio): mientras es `false` no se ofrece ni
 * se gasta. `show` queda en `false` si ya está instalada o el navegador no deja.
 *
 * `accept` hay que llamarla directo desde el toque: el navegador no abre su cartel si no.
 */
export function useInstallOffer(moment: boolean) {
  const { mode, start, iosHelpOpen, closeIosHelp } = useInstall();
  const [offered] = useState(wasOffered);
  const [answered, setAnswered] = useState(false);
  const show = moment && mode !== "none" && !offered && !answered;

  useEffect(() => {
    if (show) rememberOffered();
  }, [show]);

  return {
    show,
    ios: useInstallStore((s) => s.ios),
    accept: () => {
      start();
      // En iPhone la propuesta se queda detrás de los pasos y se va al cerrarlos.
      if (mode !== "ios") setAnswered(true);
    },
    dismiss: () => setAnswered(true),
    iosHelpOpen,
    closeIosHelp: () => {
      closeIosHelp();
      setAnswered(true);
    },
  };
}
