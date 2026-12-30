import { deletePushSubscription, savePushSubscription } from "@ynara/core/features/push";
import type { PushDevice } from "./device";
import type { DeviceSnapshot, PushSupport } from "./state";

/**
 * El dispositivo simulado de los mocks. Con MSW el service worker de la raíz es
 * `mockServiceWorker.js`: el de los avisos no se registra y el navegador no puede
 * suscribirse de verdad. Esto imita el permiso y la suscripción, y le habla al backend
 * de mentira igual que el real.
 *
 * Para ver un estado, sembralo antes de cargar (solo en desarrollo con mocks):
 * `localStorage.setItem("ynara.push.mock", '{"support":"ios-install"}')`. Campos:
 * `support` (`supported` | `unsupported` | `ios-install`), `permission` (`default` |
 * `granted` | `denied`), `subscribed` (bool) y `answer` (lo que contesta el permiso:
 * `granted`, `denied` o `default`).
 */
export const MOCK_SEED_KEY = "ynara.push.mock";
const MOCK_ENDPOINT = "https://push.example.test/ynara-mock";

type Seed = {
  support?: PushSupport;
  permission?: NotificationPermission;
  subscribed?: boolean;
  answer?: NotificationPermission;
};

let state: {
  support: PushSupport;
  permission: NotificationPermission;
  subscribed: boolean;
} | null = null;
let answer: NotificationPermission = "granted";

function current() {
  if (state) return state;
  let seed: Seed = {};
  try {
    seed = JSON.parse(window.localStorage.getItem(MOCK_SEED_KEY) ?? "{}") as Seed;
  } catch {
    seed = {};
  }
  answer = seed.answer ?? "granted";
  state = {
    support: seed.support ?? "supported",
    permission: seed.permission ?? "default",
    subscribed: seed.subscribed ?? false,
  };
  return state;
}

/** Vuelve al estado sembrado (tests). */
export function resetMockPushDevice(): void {
  state = null;
}

export const mockPushDevice: PushDevice = {
  async read(): Promise<DeviceSnapshot> {
    const s = current();
    if (s.support !== "supported") {
      return { support: s.support, permission: null, endpoint: null, serverKey: null };
    }
    return {
      support: "supported",
      permission: s.permission,
      endpoint: s.subscribed ? MOCK_ENDPOINT : null,
      serverKey: null,
    };
  },

  async enable() {
    const s = current();
    if (s.permission === "default") s.permission = answer;
    if (s.permission === "denied") return "denied";
    if (s.permission !== "granted") return "dismissed";
    await savePushSubscription({ endpoint: MOCK_ENDPOINT, keys: { p256dh: "mock", auth: "mock" } });
    s.subscribed = true;
    return "on";
  },

  async disable() {
    const s = current();
    if (!s.subscribed) return;
    s.subscribed = false;
    await deletePushSubscription(MOCK_ENDPOINT).catch(() => undefined);
  },

  async forget() {
    current().subscribed = false;
  },

  async sync({ resubscribe = false } = {}) {
    const s = current();
    if (s.support !== "supported" || s.permission !== "granted") return "none";
    if (resubscribe) s.subscribed = true;
    return s.subscribed ? "on" : "none";
  },
};
