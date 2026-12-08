"use client";

import { useEffect, useState } from "react";

/**
 * Los segundos que faltan hasta `retryAt` (`Date.now()`), redondeados para
 * arriba, o 0 si no hay plazo o ya pasó. Cambia una vez por segundo, alineado
 * al segundo entero que falta, y se queda quieto en 0.
 */
export function useRetryCountdown(retryAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const left = retryAt === undefined ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1000));

  useEffect(() => {
    if (retryAt === undefined || left === 0) return undefined;
    // Despierta justo cuando cambia el número que se ve.
    const wait = Math.max(0, retryAt - Date.now() - (left - 1) * 1000);
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [retryAt, left]);

  return left;
}

/** El plazo como se lee en el botón: «12 s» o, desde los 90 s, «2 min». */
export function retryWaitText(seconds: number): string {
  return seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
}
