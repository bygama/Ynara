import {
  deletePushSubscription,
  fetchPushConfig,
  savePushSubscription,
} from "@ynara/core/features/push";
import { isIosDevice, isRunningInstalled } from "@/features/install/platform";
import { env } from "@/lib/env";
import { base64UrlToBytes, sameBytes } from "./base64url";
import type { DeviceSnapshot, PushSupport } from "./state";

/** El service worker de los avisos, con alcance en la raíz. */
export const SW_URL = "/sw.js";

/**
 * Con qué URL se registra: lleva la de la API (`?api=`), que el worker usa para los
 * botones del aviso («Hecho», «En 10 minutos»). El worker la valida.
 */
export function swScriptUrl(apiUrl: string = env.NEXT_PUBLIC_API_URL): string {
  return `${SW_URL}?api=${encodeURIComponent(apiUrl)}`;
}
const ACTIVATE_TIMEOUT_MS = 10_000;

/** Cómo terminó el pedido de prender los avisos. */
export type EnableResult = "on" | "denied" | "dismissed";
export type SyncResult = "on" | "none" | "error";

/**
 * Los avisos en este dispositivo: el del navegador de verdad (`browserPushDevice`) o el
 * simulado de los mocks (`mockPushDevice`). `enable` tiene que llamarse directo desde el
 * gesto de la persona: lo primero que hace es pedir el permiso.
 */
export type PushDevice = {
  read(): Promise<DeviceSnapshot>;
  enable(publicKey: string): Promise<EnableResult>;
  disable(): Promise<void>;
  /** Al cerrar sesión: desuscribe y avisa al servidor con el token que se va. Nunca tira. */
  forget(token: string | null): Promise<void>;
  /**
   * Re-manda la suscripción que ya existe (upsert por endpoint): sana un servidor que la
   * perdió o que la tiene a nombre de otra cuenta del mismo navegador. Si no existe y
   * `resubscribe`, la rehace, siempre que el permiso ya esté dado: nunca lo pide. Contesta si
   * quedó una (`none`: no había nada que mandar). Nunca tira.
   */
  sync(options?: { resubscribe?: boolean }): Promise<SyncResult>;
};

export function detectSupport(win: Window): PushSupport {
  const nav = win.navigator;
  // Primero iPhone: en una pestaña de Safari no hay `PushManager`, y «no puede» sería
  // mentira: puede, instalada.
  if (isIosDevice(nav.userAgent, nav.maxTouchPoints) && !isRunningInstalled(win)) {
    return "ios-install";
  }
  if (!("serviceWorker" in nav) || !("PushManager" in win) || !("Notification" in win)) {
    return "unsupported";
  }
  return "supported";
}

/** El registro de nuestro worker, si está (con mocks el de la raíz es el de MSW). */
async function ownRegistration(): Promise<ServiceWorkerRegistration | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  const script = reg?.active?.scriptURL ?? reg?.waiting?.scriptURL ?? reg?.installing?.scriptURL;
  if (!reg || !script) return null;
  return new URL(script).pathname === SW_URL ? reg : null;
}

/** Registra el worker (idempotente) y espera a que esté activo: sin eso no hay suscripción. */
async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  const reg =
    (await ownRegistration()) ??
    (await navigator.serviceWorker.register(swScriptUrl(), { scope: "/" }));
  if (reg.active) return reg;
  const worker = reg.installing ?? reg.waiting;
  if (!worker) throw new Error("service worker sin activar");
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error("service worker sin activar")),
      ACTIVATE_TIMEOUT_MS,
    );
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") {
        window.clearTimeout(timer);
        resolve();
      } else if (worker.state === "redundant") {
        window.clearTimeout(timer);
        reject(new Error("service worker descartado"));
      }
    });
  });
  return reg;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await ownRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function subscribe(publicKey: string): Promise<void> {
  const key = base64UrlToBytes(publicKey);
  const reg = await activeRegistration();
  let sub = await reg.pushManager.getSubscription();
  // Una suscripción con otra clave no recibe nada: se rehace.
  const stored = sub?.options.applicationServerKey;
  if (sub && stored && !sameBytes(stored, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try {
    await savePushSubscription(sub.toJSON());
  } catch (error) {
    // Si el servidor no la guardó, tampoco queda acá: el interruptor dice la verdad.
    await sub.unsubscribe().catch(() => false);
    throw error;
  }
}

export const browserPushDevice: PushDevice = {
  async read() {
    const support = detectSupport(window);
    if (support !== "supported") {
      return { support, permission: null, endpoint: null, serverKey: null };
    }
    const sub = await currentSubscription();
    return {
      support,
      permission: Notification.permission,
      endpoint: sub?.endpoint ?? null,
      serverKey: sub?.options.applicationServerKey ?? null,
    };
  },

  enable(publicKey) {
    // Sin `await` antes: Safari pide el permiso solo dentro del gesto.
    return Notification.requestPermission().then(async (permission) => {
      if (permission === "denied") return "denied";
      if (permission !== "granted") return "dismissed";
      await subscribe(publicKey);
      return "on";
    });
  },

  async disable() {
    const sub = await currentSubscription();
    if (!sub) return;
    const { endpoint } = sub;
    await sub.unsubscribe();
    // Si el servidor no se entera, el push service le va a contestar 410 y lo borra él.
    await deletePushSubscription(endpoint).catch(() => undefined);
  },

  async sync({ resubscribe = false } = {}) {
    try {
      if (detectSupport(window) !== "supported" || Notification.permission !== "granted") {
        return "none";
      }
      const sub = await currentSubscription();
      if (sub) {
        await savePushSubscription(sub.toJSON());
        return "on";
      }
      const key = resubscribe ? (await fetchPushConfig()).public_key : null;
      if (!key) return "none";
      await subscribe(key);
      return "on";
    } catch {
      return "error";
    }
  },

  async forget(token) {
    try {
      if (detectSupport(window) !== "supported") return;
      const sub = await currentSubscription();
      if (!sub) return;
      const { endpoint } = sub;
      await sub.unsubscribe();
      if (token) await deletePushSubscription(endpoint, token).catch(() => undefined);
    } catch {
      // Best-effort: cerrar sesión no se traba por los avisos.
    }
  },
};
