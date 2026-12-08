"use client";

import { useEffect, useState } from "react";

/** Cuánto espera la prueba antes de darla por perdida. */
export const PROBE_TIMEOUT_MS = 3000;

/** Cada cuánto se vuelve a probar mientras se cree que no hay conexión. */
export const PROBE_INTERVAL_MS = 5000;

/**
 * Lo que se pide para probar la conexión: un archivo chico del propio origen,
 * sin caché. Nunca un tercero.
 */
export const PROBE_PATH = "/manifest.webmanifest";

/**
 * Si la red alcanza al propio origen. `HEAD` sin caché: cualquier respuesta
 * (aun un 404) prueba que hay red; solo un fallo del fetch o el plazo vencido
 * dicen que no.
 */
async function probe(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    // `fetch` crudo a propósito: es el propio origen, no el backend (`lib/api.ts`).
    await fetch(PROBE_PATH, { method: "HEAD", cache: "no-store", signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Si hay conexión. El navegador solo no alcanza (`navigator.onLine` dice
 * `false` con una red que anda, p. ej. una VPN o una placa virtual): se cree
 * que no hay conexión solo cuando el navegador dice que no **y** una prueba al
 * propio origen falla. Mientras tanto se vuelve a probar cada 5 s; el evento
 * `online` o una prueba que pasa la devuelven enseguida.
 *
 * En el servidor y al montar, hay conexión: nada se apaga de entrada.
 */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const check = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (navigator.onLine) {
        setOnline(true);
        return;
      }
      const reached = await probe();
      if (!alive) return;
      const offline = !reached && !navigator.onLine;
      setOnline(!offline);
      if (offline) timer = setTimeout(() => void check(), PROBE_INTERVAL_MS);
    };

    const onOnline = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      setOnline(true);
    };
    const onOffline = () => void check();

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    if (!navigator.onLine) void check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return online;
}
