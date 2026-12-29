import { useSyncExternalStore } from "react";

/**
 * El mensaje al que hay que ir en una charla (un resultado de la búsqueda). Va por
 * memoria y no por la dirección: es de un solo uso, y la charla puede ser la que ya
 * está abierta.
 */
export type MessageJump = { sessionId: string; messageId: string };

let current: MessageJump | null = null;
const listeners = new Set<() => void>();

function set(next: MessageJump | null): void {
  current = next;
  for (const listener of listeners) listener();
}

export function jumpToMessage(jump: MessageJump): void {
  set(jump);
}

/** Ya se fue al mensaje: volver a abrir la charla no salta otra vez. */
export function finishJump(jump: MessageJump): void {
  if (current === jump) set(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** El salto pendiente de esta charla, o `null`. */
export function useMessageJump(sessionId: string): MessageJump | null {
  const jump = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
  return jump?.sessionId === sessionId ? jump : null;
}
