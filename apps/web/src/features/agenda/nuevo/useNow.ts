"use client";

import { useEffect, useState } from "react";

/**
 * La hora de ahora, al día cada `everyMs` (y al volver a la pestaña): mueve el
 * «Ahora» del hilo, lo que ya pasó y la cuenta regresiva de «Lo próximo». El día
 * estable (las claves de cache) sale de `useLocalDay`, no de acá.
 */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, everyMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [everyMs]);
  return now;
}
