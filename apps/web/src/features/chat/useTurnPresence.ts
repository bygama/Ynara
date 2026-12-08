"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Qué muestra la cabecera del turno, y cuándo. Port de `useMostrada` y
 * `useSegundos` de Orbe (`usePresenciaDelTurno.ts`): demoras, no movimiento.
 *
 * - Un estado se muestra recién cuando lleva `SHOW_AFTER_MS`: un turno que
 *   responde más rápido nunca lo muestra.
 * - Una vez mostrado, se sostiene al menos `HOLD_MS`.
 * - Cada estado mostrado dura al menos `DWELL_MS` antes de que lo reemplace el
 *   siguiente, y un cambio espera `COALESCE_MS`: uno que va y vuelve adentro de
 *   esos 300 ms nunca se ve.
 */
const SHOW_AFTER_MS = 200;
const HOLD_MS = 500;
const DWELL_MS = 400;
const COALESCE_MS = 300;

/**
 * Lo que hace Ynara en el turno: pensar, correr una tool (con su verbo:
 * «Agendando») o escribir mientras el texto drena.
 */
export type TurnState = {
  key: "thinking" | "step" | "writing";
  verb: string;
  /** Desde cuándo cuentan los segundos (`performance.now()` del envío). */
  since: number;
};

/** Qué hace que dos estados sean el mismo: uno nuevo de estos es un cambio. */
function signatureOf(state: TurnState | null): string {
  return state === null ? "" : [state.key, state.verb, String(state.since)].join("|");
}

/** El estado crudo, con los tiempos de una presencia. */
export function useShownTurnState(raw: TurnState | null): TurnState | null {
  const [shown, setShown] = useState<TurnState | null>(null);
  const latest = useRef(raw);
  const shownAt = useRef(0);
  const changedAt = useRef(0);
  useEffect(() => {
    latest.current = raw;
  });
  const signature = signatureOf(raw);
  const shownSignature = signatureOf(shown);
  const hasShown = shown !== null;

  useEffect(() => {
    const now = performance.now();
    let next: { in: number; run: () => void } | null = null;
    if (signature === "") {
      if (hasShown) next = { in: shownAt.current + HOLD_MS - now, run: () => setShown(null) };
    } else if (!hasShown) {
      next = {
        in: SHOW_AFTER_MS,
        run: () => {
          const state = latest.current;
          if (state === null) return;
          shownAt.current = performance.now();
          changedAt.current = shownAt.current;
          setShown(state);
        },
      };
    } else if (signature !== shownSignature) {
      // Un cambio se muestra cuando el estado mostrado cumplió sus 400 ms y el
      // cambio sus 300: un paso que va y viene adentro de esos 300 nunca se ve.
      next = {
        in: Math.max(changedAt.current + DWELL_MS - now, COALESCE_MS),
        run: () => {
          changedAt.current = performance.now();
          setShown(latest.current);
        },
      };
    }
    if (next === null) return undefined;
    const timer = setTimeout(next.run, Math.max(0, next.in));
    return () => clearTimeout(timer);
  }, [signature, shownSignature, hasShown]);
  return shown;
}

/** Los segundos de un tramo en curso, enteros: «4 s», «1 min 05 s». Nada antes del primer segundo. */
export function liveSeconds(ms: number): string | null {
  if (ms < 1000) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

const RECORD_SECONDS = new Intl.NumberFormat("es-AR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Un tramo terminado, con décimas: «2,4 s». */
export function recordSeconds(ms: number): string {
  return `${RECORD_SECONDS.format(Math.max(0, ms) / 1000)} s`;
}

/**
 * Los segundos desde `since`, leídos una vez por segundo y justo en el segundo:
 * un reloj vivo late a 1 Hz con segundos enteros, y no se dibuja entre medio.
 */
export function useLiveSeconds(since: number | null): string | null {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (since === null) return undefined;
    // Un `since` nuevo (la cabecera corre el inicio al volver a pensar) se lee ya,
    // no con la hora del último segundo: si no, el número retrocede un instante.
    setNow(performance.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onSecond = () => {
      const elapsed = performance.now() - since;
      timer = setTimeout(
        () => {
          setNow(performance.now());
          onSecond();
        },
        1000 - (elapsed % 1000),
      );
    };
    onSecond();
    return () => clearTimeout(timer);
  }, [since]);
  return since === null ? null : liveSeconds(Math.max(0, now - since));
}
