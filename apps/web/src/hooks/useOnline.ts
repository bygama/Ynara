"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";

/** Cuánto espera la prueba antes de darla por perdida. */
export const PROBE_TIMEOUT_MS = 3000;

/** Cada cuánto se vuelve a probar mientras se cree que no hay conexión. */
export const PROBE_INTERVAL_MS = 5000;

/**
 * Lo que se pide para probar la conexión: el liveness del backend
 * (`GET /v1/health`, `apps/backend/app/api/v1/health.py`), que no toca la base
 * ni pide sesión. Es a quien el chat necesita alcanzar: el origen de la web
 * puede contestar (una caché, el service worker) con el backend fuera de
 * alcance. Nunca un tercero.
 */
export function probeUrl(): string {
  return `${env.NEXT_PUBLIC_API_URL}/v1/health`;
}

/**
 * Si la red alcanza al backend. Sin caché: cualquier respuesta (aun un 5xx)
 * prueba que hay red; solo un fallo del fetch o el plazo vencido dicen que no.
 */
async function probe(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    // `fetch` crudo a propósito: sin token ni refresh (`lib/api.ts`), es una
    // prueba de red, no un pedido de la persona.
    await fetch(probeUrl(), { cache: "no-store", signal: controller.signal });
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
 * backend falla. Mientras tanto se vuelve a probar cada 5 s; el evento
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
