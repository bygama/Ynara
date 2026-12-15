"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";

/**
 * Cuánto de una respuesta se muestra: las palabras llegan en ráfagas y la
 * persona las recibe de a una. Port del `useRitmoDelTurno` de Orbe, que porta el
 * modo fundido del `ResponseStream` de prompt-kit (MIT © ibelick) y la cadencia
 * del `smoothStream` del AI SDK.
 *
 * - **Ritmo**: una palabra cada `wordMax` (30 ms) mientras lo pendiente es poco,
 *   más rápido cuanto más se acumula, y lo que llegó hace `maxBehind` se muestra
 *   ya. 0,4 s, como Orbe: con el streaming real (ADR-036) los tokens llegan de a
 *   poco y el ritmo va apenas detrás de la red. Antes era 1,5 s, cuando el backend
 *   mandaba la respuesta entera de una ráfaga; con eso lo mostrado quedaba hasta
 *   un segundo y medio atrás de lo que ya había llegado. Con el stream cosmético
 *   (`CHAT_STREAM_LIVE=false` o el turno de crisis) la respuesta sigue llegando de
 *   una ráfaga: ahí entra entera en menos de medio segundo, de a varias palabras.
 * - **`shown` y `settled`**, offsets en el texto: lo que se muestra y lo que se
 *   mostraba hace 250 ms. Las palabras entre los dos son las que todavía están
 *   entrando (`ynara-word`); «nueva» es un offset, así que una palabra que React
 *   vuelve a montar no entra dos veces.
 * - **En reposo al montar**: lo que ya llegó se muestra entero; un historial que
 *   se vuelve a dibujar no se repite.
 * - **El `done` no corta el ritmo** (a diferencia de Orbe): con la ráfaga, el
 *   `done` llega pegado al último token y cortar ahí mostraría todo de golpe.
 *   `flush` sí lo corta: una respuesta cancelada o con error se muestra entera.
 * - **Movimiento reducido**: sin ritmo ni desenfoque; las palabras aparecen
 *   como llegan.
 * - **Texto retirado** (`discard`, ADR-040): si el texto deja de ser la
 *   continuación del anterior, el ritmo vuelve a cero; si no, el texto nuevo
 *   saldría de golpe hasta el largo del retirado, a veces a mitad de palabra.
 */
export const TURN_PACE = {
  /** Segundos por palabra como mucho. */
  wordMax: 0.03,
  /** Lo más atrás de la red que puede quedar lo mostrado, en segundos. */
  maxBehind: 0.4,
} as const;

/** Lo que dura la entrada de una palabra (`--motion-word`). */
export const WORD_MS = 200;

/** Cuánto lleva una palabra su clase de entrada: su desenfoque y unos cuadros de margen. */
const SETTLE_MS = WORD_MS + 50;

export type TurnPace = {
  /** Offset hasta donde se muestra el texto. */
  shown: number;
  /** Offset de lo que se mostraba hace 250 ms: lo que sigue está entrando. */
  settled: number;
};

/** El offset después de la próxima palabra desde `from`: sus espacios y después sus letras. */
function endOfWord(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text.charAt(i))) i += 1;
  while (i < text.length && !/\s/.test(text.charAt(i))) i += 1;
  return i;
}

function wordsIn(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

/**
 * El texto anterior se retiró: el nuevo no lo continúa. Que sea su final no cuenta (tras
 * un rechazo queda solo el acuse, que ya estaba a la vista).
 */
function retracted(previous: string, text: string): boolean {
  return !text.startsWith(previous) && !(text !== "" && previous.endsWith(text));
}

export function useTurnPace(text: string, flush: boolean): TurnPace {
  const reduced = useReducedMotion();
  const total = text.length;
  const [pace, setPace] = useState<TurnPace>(() => ({ shown: total, settled: total }));
  // El estado propio del drenaje, que lee y escribe el loop de cuadros; React se
  // entera por `setPace` cuando cambia.
  const current = useRef<TurnPace>(pace);
  const history = useRef<{ t: number; shown: number }[]>([]);
  // Cuándo llegó cada largo: lo que llegó hace `maxBehind` se muestra, sea cual sea el ritmo.
  const arrivals = useRef<{ t: number; length: number }[]>([]);
  // El texto del último efecto, para ver si el actual lo continúa.
  const previousText = useRef(text);
  const restarted = retracted(previousText.current, text);

  useEffect(() => {
    const restart = retracted(previousText.current, text);
    previousText.current = text;
    if (reduced) return undefined;
    const { wordMax, maxBehind } = TURN_PACE;
    if (restart) {
      current.current = { shown: 0, settled: 0 };
      history.current = [];
      arrivals.current = [];
      setPace(current.current);
    }
    if (flush) current.current = { ...current.current, shown: text.length };
    if (text.length > (arrivals.current.at(-1)?.length ?? 0))
      arrivals.current.push({ t: performance.now(), length: text.length });
    let frame = 0;
    let previous = performance.now();
    let accrued = 0;

    const step = (now: number) => {
      const before = current.current;
      let { shown } = before;
      accrued += (now - previous) / 1000;
      previous = now;
      const pending = wordsIn(text.slice(shown));
      // Nunca más lento que una palabra cada `wordMax`; más rápido cuanto más
      // se acumula, así se drena dentro de `maxBehind`.
      const each = Math.min(wordMax, maxBehind / Math.max(1, pending));
      while (accrued >= each && shown < text.length) {
        shown = endOfWord(text, shown);
        accrued -= each;
      }
      // Nunca más de `maxBehind` detrás de la red: lo que llegó hace tanto se muestra ya.
      const due = arrivals.current.filter((arrival) => arrival.t <= now - maxBehind * 1000);
      shown = Math.max(shown, Math.min(text.length, due.at(-1)?.length ?? 0));
      arrivals.current = arrivals.current.filter((arrival) => arrival.length > shown);
      if (shown >= text.length) accrued = 0;

      history.current.push({ t: now, shown });
      const past = history.current.filter((entry) => entry.t <= now - SETTLE_MS);
      const settled = past.at(-1)?.shown ?? before.settled;
      history.current = history.current.filter((entry) => entry.t > now - SETTLE_MS * 2);

      if (shown !== before.shown || settled !== before.settled) {
        current.current = { shown, settled };
        setPace(current.current);
      }
      if (shown < text.length || settled < shown) frame = requestAnimationFrame(step);
    };

    if (current.current.shown < text.length || current.current.settled < current.current.shown)
      frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [text, flush, reduced]);

  if (reduced) return { shown: total, settled: total };
  if (restarted && !flush) return { shown: 0, settled: 0 };
  const shown = flush ? total : Math.min(pace.shown, total);
  return { shown, settled: Math.min(pace.settled, shown) };
}
