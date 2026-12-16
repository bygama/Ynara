import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

/**
 * El service worker de `public/sw.js`, cargado con un `self` simulado: se capturan sus
 * oyentes y se les pasan eventos de mentira.
 */
const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(join(here, "../../../public/sw.js"), "utf8");
const ORIGIN = "https://ynara.app";
const API = "https://api.ynara.app";
const withApi = (api: string) => `${ORIGIN}/sw.js?api=${encodeURIComponent(api)}`;

type Listener = (event: FakeEvent) => void;
type FakeEvent = Record<string, unknown> & { waitUntil: (p: Promise<unknown>) => void };
type FakeClient = {
  url: string;
  focus: ReturnType<typeof vi.fn>;
  navigate: ReturnType<typeof vi.fn>;
};
type Options = {
  windows?: FakeClient[];
  /** Con qué URL se registró el worker. */
  href?: string;
  /** `Notification.maxActions`; `null`, sin `Notification`. */
  maxActions?: number | null;
  fetch?: ReturnType<typeof vi.fn>;
};

function load({ windows = [], href = withApi(API), maxActions = 2, fetch }: Options = {}) {
  const listeners: Record<string, Listener> = {};
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => null);
  const fetchImpl = fetch ?? vi.fn(async () => ({ ok: true, status: 204 }));
  const self = {
    location: { origin: ORIGIN, href },
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => windows), openWindow, claim: vi.fn() },
    Notification: maxActions === null ? undefined : { maxActions },
    fetch: fetchImpl,
    skipWaiting: vi.fn(),
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
  };
  new Function("self", SOURCE)(self);

  async function fire(type: string, extra: Record<string, unknown>) {
    const waits: Promise<unknown>[] = [];
    listeners[type]?.({ ...extra, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  }
  return { fire, showNotification, openWindow, fetch: fetchImpl };
}

const pushData = (value: unknown) => ({
  json: () => (typeof value === "string" ? JSON.parse(value) : value),
});

/** Lo que recibió `showNotification` en su llamada `n`. */
function shown(sw: ReturnType<typeof load>, n = 0) {
  return sw.showNotification.mock.calls[n] as unknown as [string, Record<string, unknown>];
}

function client(url: string): FakeClient {
  const c: FakeClient = { url, focus: vi.fn(), navigate: vi.fn() };
  c.focus.mockResolvedValue(c);
  c.navigate.mockImplementation(async (to: string) => ({ ...c, url: to }));
  return c;
}

const REMINDER = {
  title: "Llamar a Ana",
  body: "Recordatorio · 19:34",
  url: "/hoy",
  tag: "reminder:1",
  actions: [
    { action: "done", title: "Hecho" },
    { action: "snooze", title: "En 10 minutos" },
  ],
  action_token: "tok-123",
};

describe("sw.js · push", () => {
  it("muestra el aviso con título, texto, etiqueta, ícono, badge monocromo y la url absoluta", async () => {
    const sw = load();
    await sw.fire("push", {
      data: pushData({
        title: "Ynara",
        body: "Así te van a llegar los avisos.",
        url: "/tu",
        tag: "test",
      }),
    });
    expect(sw.showNotification).toHaveBeenCalledWith("Ynara", {
      body: "Así te van a llegar los avisos.",
      tag: "test",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      data: { url: `${ORIGIN}/tu` },
    });
  });

  it("sin payload, o con uno que no es JSON, igual muestra un aviso de Ynara", async () => {
    const sw = load();
    await sw.fire("push", { data: null });
    await sw.fire("push", { data: pushData("{roto") });
    await sw.fire("push", { data: pushData(42) });
    expect(sw.showNotification).toHaveBeenCalledTimes(3);
    for (let n = 0; n < 3; n++) {
      const [title, options] = shown(sw, n);
      expect(title).toBe("Ynara");
      expect(options.data).toEqual({ url: `${ORIGIN}/hoy` });
    }
  });

  it("una url de otro origen se cambia por Hoy", async () => {
    const sw = load();
    await sw.fire("push", { data: pushData({ title: "x", url: "https://malo.example/robar" }) });
    expect(shown(sw)[1].data).toEqual({ url: `${ORIGIN}/hoy` });
  });

  it("un recordatorio lleva sus botones y guarda el token", async () => {
    const sw = load();
    await sw.fire("push", { data: pushData(REMINDER) });
    const [title, options] = shown(sw);
    expect(title).toBe("Llamar a Ana");
    expect(options.actions).toEqual(REMINDER.actions);
    expect(options.data).toEqual({ url: `${ORIGIN}/hoy`, actionToken: "tok-123" });
  });

  it("sin soporte de botones, el aviso sale sin ellos ni el token", async () => {
    for (const maxActions of [0, null]) {
      const sw = load({ maxActions });
      await sw.fire("push", { data: pushData(REMINDER) });
      const options = shown(sw)[1];
      expect(options.actions).toBeUndefined();
      expect(options.data).toEqual({ url: `${ORIGIN}/hoy` });
    }
  });

  it("solo los botones conocidos, y los que entran", async () => {
    const sw = load({ maxActions: 1 });
    await sw.fire("push", {
      data: pushData({
        ...REMINDER,
        actions: [{ action: "borrar", title: "Borrar" }, ...REMINDER.actions],
      }),
    });
    expect(shown(sw)[1].actions).toEqual([{ action: "done", title: "Hecho" }]);
  });
});

describe("sw.js · botones del aviso", () => {
  const reminderNotification = (data: Record<string, unknown> = {}) => ({
    close: vi.fn(),
    data: { url: `${ORIGIN}/hoy`, actionToken: "tok-123", ...data },
  });

  it.each([
    "done",
    "snooze",
  ])("«%s» se resuelve con la API, sin sesión, y cierra el aviso", async (action) => {
    const sw = load();
    const n = reminderNotification();
    await sw.fire("notificationclick", { action, notification: n });
    expect(sw.fetch).toHaveBeenCalledWith(
      `${API}/v1/push/actions`,
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "tok-123", action }),
        credentials: "omit",
        mode: "cors",
      }),
    );
    expect(n.close).toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it("si la API contesta con error, abre la app donde estaba el aviso", async () => {
    for (const status of [401, 404, 410, 500]) {
      const sw = load({ fetch: vi.fn(async () => ({ ok: false, status })) });
      const n = reminderNotification();
      await sw.fire("notificationclick", { action: "done", notification: n });
      expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
      expect(n.close).toHaveBeenCalled();
    }
  });

  it("sin red, abre la app", async () => {
    const sw = load({ fetch: vi.fn(async () => Promise.reject(new TypeError("offline"))) });
    await sw.fire("notificationclick", { action: "snooze", notification: reminderNotification() });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
  });

  it("si la API no contesta a tiempo, corta el pedido y abre la app", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
          }),
      );
      const sw = load({ fetch });
      const done = sw.fire("notificationclick", {
        action: "done",
        notification: reminderNotification(),
      });
      await vi.advanceTimersByTimeAsync(4999);
      expect(sw.openWindow).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sin token, no llama a la API: abre la app", async () => {
    const sw = load();
    await sw.fire("notificationclick", {
      action: "done",
      notification: reminderNotification({ actionToken: undefined }),
    });
    expect(sw.fetch).not.toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
  });

  it.each([
    ["sin api", `${ORIGIN}/sw.js`],
    ["api en http fuera de localhost", withApi("http://api.ynara.app")],
    ["api que no es una URL", withApi("no es url")],
    ["api con usuario", withApi("https://yo:clave@api.ynara.app")],
    ["api de otro esquema", withApi("javascript:alert(1)")],
  ])("%s: los botones abren la app", async (_, href) => {
    const sw = load({ href });
    await sw.fire("notificationclick", { action: "done", notification: reminderNotification() });
    expect(sw.fetch).not.toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
  });

  it("en desarrollo acepta http en localhost y saca la barra del final", async () => {
    const sw = load({ href: withApi("http://localhost:8080/") });
    await sw.fire("notificationclick", { action: "done", notification: reminderNotification() });
    expect(sw.fetch).toHaveBeenCalledWith(
      "http://localhost:8080/v1/push/actions",
      expect.anything(),
    );
  });
});

describe("sw.js · toque en el aviso", () => {
  const notification = (url: unknown) => ({ close: vi.fn(), data: { url } });

  it("con una pestaña de Ynara, la enfoca y la lleva a la url", async () => {
    const tab = client(`${ORIGIN}/chat`);
    const sw = load({ windows: [tab] });
    const n = notification(`${ORIGIN}/agenda`);
    await sw.fire("notificationclick", { action: "", notification: n });
    expect(n.close).toHaveBeenCalled();
    expect(tab.focus).toHaveBeenCalled();
    expect(tab.navigate).toHaveBeenCalledWith(`${ORIGIN}/agenda`);
    expect(sw.openWindow).not.toHaveBeenCalled();
    expect(sw.fetch).not.toHaveBeenCalled();
  });

  it("si ya está en esa url, solo la enfoca", async () => {
    const tab = client(`${ORIGIN}/hoy`);
    const sw = load({ windows: [tab] });
    await sw.fire("notificationclick", { notification: notification(`${ORIGIN}/hoy`) });
    expect(tab.focus).toHaveBeenCalled();
    expect(tab.navigate).not.toHaveBeenCalled();
  });

  it("sin pestaña, o si no la puede mover, abre una nueva", async () => {
    const none = load();
    await none.fire("notificationclick", { notification: notification(`${ORIGIN}/tu`) });
    expect(none.openWindow).toHaveBeenCalledWith(`${ORIGIN}/tu`);

    const stuck = client(`${ORIGIN}/chat`);
    stuck.navigate.mockRejectedValue(new TypeError("no controlada"));
    const sw = load({ windows: [stuck] });
    await sw.fire("notificationclick", { notification: notification(`${ORIGIN}/agenda`) });
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/agenda`);
  });

  it("no abre otro origen ni se fija en pestañas ajenas", async () => {
    const other = client("https://otro.example/");
    const sw = load({ windows: [other] });
    await sw.fire("notificationclick", { notification: notification("https://malo.example/x") });
    expect(other.focus).not.toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/hoy`);
  });
});
