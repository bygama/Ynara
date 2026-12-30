import { SessionChangedError } from "@ynara/core/api";
import { logOut } from "@ynara/core/features/auth";
import { useRef, useState } from "react";
import { useUserStore } from "@/stores/user";

/*
 * Cambiar la contraseña, crearla o cerrar las otras sesiones corta en el servidor TODAS las
 * sesiones, también la de acá, y devuelve tokens nuevos para seguir. Entre el corte y que se
 * guardan, cualquier otro pedido (de esta pestaña o de otra) recibe un 401 que no quiere decir
 * que la sesión se perdió.
 */

/** Una marca por cambio, con su propio id: dos pestañas pueden estar cambiando a la vez. */
const PREFIX = "ynara.session-change.";
/** Cuánto vale una marca que nadie renueva: la pestaña que la puso se cerró. */
export const SESSION_CHANGE_WAIT_MS = 10_000;
const RENEW_MS = 3_000;
const POLL_MS = 100;

let mine: { key: string; timer: ReturnType<typeof setInterval> } | null = null;

/**
 * Avisa a todas las pestañas que un cambio está en camino, y renueva el aviso hasta que se
 * suelte. Lo prende el cliente HTTP al mandar el pedido y lo suelta con un 401: si no, el
 * propio cambio se esperaría a sí mismo para renovar su sesión.
 */
export function markSessionChange(sending: boolean): void {
  if (sending === (mine !== null)) return;
  if (mine) {
    clearInterval(mine.timer);
    try {
      window.localStorage.removeItem(mine.key);
    } catch {
      // Almacenamiento bloqueado: nunca hubo marca.
    }
    mine = null;
    return;
  }
  const key = `${PREFIX}${Math.random().toString(36).slice(2)}`;
  const write = () => {
    try {
      window.localStorage.setItem(key, String(Date.now() + SESSION_CHANGE_WAIT_MS));
    } catch {
      // Almacenamiento bloqueado: nadie espera, como antes.
    }
  };
  write();
  mine = { key, timer: setInterval(write, RENEW_MS) };
}

function changing(): boolean {
  try {
    const { localStorage } = window;
    let alive = false;
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      const left = Number(localStorage.getItem(key)) - Date.now();
      if (left > 0 && left <= SESSION_CHANGE_WAIT_MS) alive = true;
      else localStorage.removeItem(key);
    }
    return alive;
  } catch {
    return false;
  }
}

/** Espera a que terminen los cambios en curso, si hay alguno. */
export async function sessionChangeSettled(): Promise<void> {
  while (changing()) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

/**
 * Para los pedidos que devuelven tokens nuevos: `run` envuelve el pedido y `saveTokens` los
 * guarda, pero solo si adentro sigue la misma cuenta que lo empezó. Si salió o entró otra
 * (acá o en otra pestaña), el par nuevo se revoca y el pedido falla con
 * `SessionChangedError`: no hay nada que contarle a quien está ahora.
 */
export function useSessionChange() {
  const owner = useRef<string | null>(null);
  const [change] = useState(() => ({
    async run<T>(request: () => Promise<T>): Promise<T> {
      owner.current = useUserStore.getState().userId;
      try {
        return await request();
      } finally {
        markSessionChange(false);
      }
    },
    saveTokens(tokens: { access_token: string; refresh_token: string }): void {
      // Otra pestaña pudo cambiar de cuenta y su evento `storage` no haber llegado.
      void useUserStore.persist.rehydrate();
      const { userId, setTokens } = useUserStore.getState();
      if (userId === null || userId !== owner.current) {
        void logOut(tokens.access_token).catch(() => undefined);
        throw new SessionChangedError();
      }
      setTokens({ token: tokens.access_token, refreshToken: tokens.refresh_token });
    },
  }));
  return change;
}
