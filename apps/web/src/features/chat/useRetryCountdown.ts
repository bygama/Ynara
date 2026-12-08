"use client";

import { useEffect, useState } from "react";

/**
 * Desde cuántos segundos de espera no hay cuenta regresiva: contar minutos u
 * horas no ayuda; se dice la hora y el botón espera escondido.
 */
export const LONG_WAIT_SECONDS = 5 * 60;

/**
 * Los segundos que faltan hasta `retryAt` (`Date.now()`), redondeados para
 * arriba, o 0 si no hay plazo o ya pasó. Hasta `LONG_WAIT_SECONDS` cambia una
 * vez por segundo, alineado al segundo entero que falta; antes, despierta una
 * sola vez, cuando la espera entra en esos 5 minutos. Se queda quieto en 0.
 */
export function useRetryCountdown(retryAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const left = retryAt === undefined ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1000));

  useEffect(() => {
    if (retryAt === undefined || left === 0) return undefined;
    // Despierta justo cuando cambia el número que se ve (o cuando la espera
    // larga se vuelve corta).
    const until = left > LONG_WAIT_SECONDS ? LONG_WAIT_SECONDS : left - 1;
    const wait = Math.max(0, retryAt - Date.now() - until * 1000);
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [retryAt, left]);

  return left;
}

/** El plazo como se lee en el botón: «12 s» o, desde los 90 s, «2 min». */
export function retryWaitText(seconds: number): string {
  return seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
}

const CLOCK = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** La hora de un instante en la zona del dispositivo: «00:00». */
export function clockTime(at: number): string {
  return CLOCK.format(at);
}
