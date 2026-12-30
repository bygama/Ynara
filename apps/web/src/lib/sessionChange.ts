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

const KEY = "ynara.session-change";
/**
 * Cuánto se espera, como mucho, un cambio en curso. Tiene tope porque el propio cambio puede
 * recibir el 401 y pedir renovar: sin él se esperarían uno al otro.
 */
export const SESSION_CHANGE_WAIT_MS = 10_000;
const POLL_MS = 100;

/** Avisa a todas las pestañas que hay un cambio en curso. Devuelve cómo avisar que terminó. */
export function startSessionChange(): () => void {
  try {
    window.localStorage.setItem(KEY, String(Date.now() + SESSION_CHANGE_WAIT_MS));
  } catch {
    // Almacenamiento bloqueado: nadie espera, como antes.
  }
  return () => {
    try {
      window.localStorage.removeItem(KEY);
    } catch {
      // Igual que arriba.
    }
  };
}

function changing(): boolean {
  try {
    const left = Number(window.localStorage.getItem(KEY)) - Date.now();
    return left > 0 && left <= SESSION_CHANGE_WAIT_MS;
  } catch {
    return false;
  }
}

/** Espera a que termine el cambio en curso, si hay uno, con un tope de tiempo. */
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
      const end = startSessionChange();
      try {
        return await request();
      } finally {
        end();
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
