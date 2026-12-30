import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  savePushSubscription: vi.fn(),
  deletePushSubscription: vi.fn(),
  fetchPushConfig: vi.fn(),
}));
vi.mock("@ynara/core/features/push", () => core);

const { browserPushDevice, detectSupport, swScriptUrl } = await import("./device");
const { base64UrlToBytes } = await import("./base64url");

const KEY = "AQIDBA";
const OTHER = "BQYHCA";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

function fakeSub(endpoint: string, key = KEY) {
  return {
    endpoint,
    options: { applicationServerKey: base64UrlToBytes(key).buffer },
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: vi.fn(async () => true),
  };
}
type FakeSub = ReturnType<typeof fakeSub>;

let current: FakeSub | null;
const pushManager = {
  getSubscription: vi.fn(async () => current),
  subscribe: vi.fn(async () => {
    current = fakeSub("https://push.example/new");
    return current;
  }),
};
const registration = { active: { scriptURL: "http://localhost/sw.js" }, pushManager };
const serviceWorker = {
  getRegistration: vi.fn(async () => registration as unknown),
  register: vi.fn(async () => registration),
};
const notification = {
  permission: "default" as NotificationPermission,
  requestPermission: vi.fn(async () => "granted" as NotificationPermission),
};

function define(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
}

beforeEach(() => {
  current = null;
  notification.permission = "default";
  notification.requestPermission.mockResolvedValue("granted");
  serviceWorker.getRegistration.mockResolvedValue(registration);
  core.savePushSubscription.mockResolvedValue(undefined);
  core.deletePushSubscription.mockResolvedValue(undefined);
  define(navigator, "serviceWorker", serviceWorker);
  define(window, "PushManager", function PushManager() {});
  define(window, "Notification", notification);
});

afterEach(() => {
  for (const key of ["serviceWorker", "userAgent"]) Reflect.deleteProperty(navigator, key);
  for (const key of ["PushManager", "Notification"]) Reflect.deleteProperty(window, key);
});

describe("swScriptUrl", () => {
  it("lleva la URL de la API codificada", () => {
    expect(swScriptUrl("https://api.ynara.app")).toBe("/sw.js?api=https%3A%2F%2Fapi.ynara.app");
  });
});

describe("detectSupport", () => {
  it("con service worker, PushManager y Notification, puede", () => {
    expect(detectSupport(window)).toBe("supported");
  });

  it("sin PushManager, no puede", () => {
    Reflect.deleteProperty(window, "PushManager");
    expect(detectSupport(window)).toBe("unsupported");
  });

  it("un iPhone en Safari pide instalar antes que decir que no puede", () => {
    Reflect.deleteProperty(window, "PushManager");
    define(navigator, "userAgent", IPHONE);
    expect(detectSupport(window)).toBe("ios-install");
  });
});

describe("browserPushDevice", () => {
  it("lee el permiso y la suscripción del navegador", async () => {
    current = fakeSub("https://push.example/1");
    notification.permission = "granted";
    const snap = await browserPushDevice.read();
    expect(snap).toMatchObject({
      support: "supported",
      permission: "granted",
      endpoint: "https://push.example/1",
    });
  });

  it("no toma el worker de MSW como propio", async () => {
    serviceWorker.getRegistration.mockResolvedValue({
      active: { scriptURL: "http://localhost/mockServiceWorker.js" },
      pushManager,
    });
    current = fakeSub("https://push.example/msw");
    expect((await browserPushDevice.read()).endpoint).toBeNull();
  });

  it("pide el permiso en el mismo gesto, suscribe con la clave en bytes y la manda", async () => {
    const result = browserPushDevice.enable(KEY);
    // Lo primero, sin esperar nada: Safari lo exige dentro del gesto.
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(await result).toBe("on");
    expect(pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(KEY),
    });
    expect(core.savePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://push.example/new" }),
    );
  });

  it("si la persona dice que no, no suscribe", async () => {
    notification.requestPermission.mockResolvedValue("denied");
    expect(await browserPushDevice.enable(KEY)).toBe("denied");
    notification.requestPermission.mockResolvedValue("default");
    expect(await browserPushDevice.enable(KEY)).toBe("dismissed");
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("con una suscripción de otra clave, la rehace", async () => {
    const old = fakeSub("https://push.example/old", OTHER);
    current = old;
    await browserPushDevice.enable(KEY);
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
  });

  it("con la misma clave, la reusa", async () => {
    current = fakeSub("https://push.example/same");
    await browserPushDevice.enable(KEY);
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(core.savePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://push.example/same" }),
    );
  });

  it("si el servidor no la guarda, la deshace y tira", async () => {
    core.savePushSubscription.mockRejectedValue(new Error("500"));
    await expect(browserPushDevice.enable(KEY)).rejects.toThrow("500");
    expect(current?.unsubscribe).toHaveBeenCalled();
  });

  it("apagar desuscribe y borra por endpoint", async () => {
    const sub = fakeSub("https://push.example/1");
    current = sub;
    await browserPushDevice.disable();
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(core.deletePushSubscription).toHaveBeenCalledWith("https://push.example/1");
  });

  it("al cerrar sesión desuscribe y borra con el token que se va, sin tirar nunca", async () => {
    const sub = fakeSub("https://push.example/1");
    current = sub;
    core.deletePushSubscription.mockRejectedValue(new Error("401"));
    await expect(browserPushDevice.forget("tok")).resolves.toBeUndefined();
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(core.deletePushSubscription).toHaveBeenCalledWith("https://push.example/1", "tok");
  });

  it("sync re-manda una suscripción que ya existe, solo con permiso", async () => {
    current = fakeSub("https://push.example/1");
    await browserPushDevice.sync();
    expect(core.savePushSubscription).not.toHaveBeenCalled();
    notification.permission = "granted";
    await browserPushDevice.sync();
    expect(core.savePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://push.example/1" }),
    );
  });

  it("sync rehace la que se perdió solo si se lo piden y con el permiso ya dado", async () => {
    core.fetchPushConfig.mockResolvedValue({ public_key: KEY });
    expect(await browserPushDevice.sync({ resubscribe: true })).toBe("none");
    notification.permission = "granted";
    expect(await browserPushDevice.sync()).toBe("none");
    expect(pushManager.subscribe).not.toHaveBeenCalled();

    expect(await browserPushDevice.sync({ resubscribe: true })).toBe("on");
    expect(core.savePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://push.example/new" }),
    );
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it("si el servidor no contesta, sync lo dice y no tira", async () => {
    current = fakeSub("https://push.example/1");
    notification.permission = "granted";
    core.savePushSubscription.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await browserPushDevice.sync()).toBe("error");
  });
});
