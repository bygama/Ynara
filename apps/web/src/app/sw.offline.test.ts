import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * La mitad de `public/sw.js` que da la página de «sin conexión» (los avisos se prueban en
 * `features/push/sw.test.ts`). Lo delicado: qué guarda, qué borra y qué deja pasar.
 */
const publicFile = (name: string) => readFileSync(join(process.cwd(), "public", name), "utf8");
const SOURCE = publicFile("sw.js");
const ORIGIN = "https://ynara.test";
const API = "https://api.ynara.test";

type FakeEvent = Record<string, unknown>;

/** Cachés de mentira: nombre → dirección → respuesta. */
let stored: Map<string, Map<string, string>>;
const network = vi.fn<(request: unknown) => Promise<string>>();

function load() {
  const listeners: Record<string, (event: FakeEvent) => void> = {};
  const caches = {
    open: async (name: string) => {
      const entries = stored.get(name) ?? new Map<string, string>();
      stored.set(name, entries);
      return {
        add: async (request: Request) => {
          const response = await network(request);
          entries.set(new URL(request.url).pathname, response);
        },
        match: async (path: string) => entries.get(path),
      };
    },
    keys: async () => [...stored.keys()],
    delete: async (name: string) => stored.delete(name),
  };
  const self = {
    location: { origin: ORIGIN, href: `${ORIGIN}/sw.js?api=${encodeURIComponent(API)}` },
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(),
    fetch: (request: unknown) => network(request),
    caches,
    addEventListener: (type: string, fn: (event: FakeEvent) => void) => {
      listeners[type] = fn;
    },
  };
  new Function("self", SOURCE)(self);

  const lifecycle = async (type: "install" | "activate") => {
    const waits: Promise<unknown>[] = [];
    listeners[type]?.({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  /** Lo que el worker responde a un pedido, o `undefined` si lo deja pasar. */
  const request = (url: string, init: { mode?: string; method?: string } = {}) => {
    let answer: Promise<unknown> | undefined;
    listeners.fetch?.({
      request: { url, mode: "cors", method: "GET", ...init },
      respondWith: (p: Promise<unknown>) => {
        answer = p;
      },
    });
    return answer;
  };
  return { self, lifecycle, request };
}

beforeEach(() => {
  stored = new Map();
  network.mockReset().mockResolvedValue("de la red");
});

describe("sw.js · sin conexión", () => {
  it("al instalarse guarda solo la página de respaldo, y toma el lugar de la versión anterior", async () => {
    const { self, lifecycle } = load();
    await lifecycle("install");
    expect(self.skipWaiting).toHaveBeenCalled();
    expect([...stored.values()].flatMap((c) => [...c.keys()])).toEqual(["/offline.html"]);
  });

  it("si no puede guardarla, se instala igual: los avisos no dependen de ella", async () => {
    network.mockRejectedValue(new TypeError("sin red"));
    const { lifecycle } = load();
    await expect(lifecycle("install")).resolves.toBeUndefined();
  });

  it("al activarse borra las versiones anteriores de la página, y nada más", async () => {
    const { self, lifecycle } = load();
    await lifecycle("install");
    const [current] = [...stored.keys()];
    stored.set("ynara-offline-v0", new Map());
    stored.set("de-otra-cosa", new Map());
    await lifecycle("activate");
    expect([...stored.keys()].sort()).toEqual(["de-otra-cosa", current].sort());
    expect(self.clients.claim).toHaveBeenCalled();
  });

  it("con red, abrir una página la trae siempre de la red y no la guarda", async () => {
    const { lifecycle, request } = load();
    await lifecycle("install");
    const before = JSON.stringify([...stored].map(([name, c]) => [name, [...c]]));
    expect(await request(`${ORIGIN}/hoy`, { mode: "navigate" })).toBe("de la red");
    expect(JSON.stringify([...stored].map(([name, c]) => [name, [...c]]))).toBe(before);
  });

  it("sin red, abrir una página muestra la de respaldo", async () => {
    network.mockResolvedValueOnce("la de respaldo");
    const { lifecycle, request } = load();
    await lifecycle("install");
    network.mockRejectedValue(new TypeError("sin red"));
    expect(await request(`${ORIGIN}/agenda`, { mode: "navigate" })).toBe("la de respaldo");
  });

  it("sin red y sin respaldo, falla como falla siempre", async () => {
    network.mockRejectedValue(new TypeError("sin red"));
    const { request } = load();
    await expect(request(`${ORIGIN}/hoy`, { mode: "navigate" })).rejects.toThrow("sin red");
  });

  it.each([
    ["la API", `${API}/v1/tasks`, {}],
    ["los datos de una página", `${ORIGIN}/hoy?_rsc=1`, {}],
    ["el código de la app", `${ORIGIN}/_next/static/chunks/a.js`, { mode: "no-cors" }],
    ["un formulario", `${ORIGIN}/hoy`, { mode: "navigate", method: "POST" }],
    ["otra web", "https://otra.test/", { mode: "navigate" }],
  ])("no se mete con %s", (_what, url, init) => {
    const { request } = load();
    expect(request(url, init)).toBeUndefined();
    expect(network).not.toHaveBeenCalled();
  });
});

describe("offline.html", () => {
  const html = publicFile("offline.html");

  it("se basta sola: sin red no puede pedir nada", () => {
    expect(html).not.toMatch(/<link\b|<img\b|\bsrc=|@import|url\((?!#)/);
    expect(html).not.toContain("_next/");
  });

  describe("vuelve sola", () => {
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? "";
    const reload = vi.fn();
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<{ ok: boolean }>>();

    beforeEach(() => {
      vi.useFakeTimers();
      reload.mockReset();
      fetchMock.mockReset().mockResolvedValue({ ok: false });
      document.body.innerHTML = "<button>Reintentar</button>";
      const location = { pathname: "/hoy", href: `${ORIGIN}/hoy`, reload, replace: vi.fn() };
      new Function("location", "fetch", "addEventListener", script)(location, fetchMock, vi.fn());
    });
    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
      document.body.innerHTML = "";
    });

    it("cuando el servidor contesta, aunque el navegador nunca se haya creído sin red", async () => {
      fetchMock.mockRejectedValueOnce(new TypeError("DNS"));
      await vi.advanceTimersByTimeAsync(35_000);
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(reload).not.toHaveBeenCalled();
      fetchMock.mockResolvedValue({ ok: true });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(reload).toHaveBeenCalled();
    });
  });

  it("respeta el tema que eligió la persona", () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    const run = () => {
      document.documentElement.className = "";
      new Function(script)();
      return document.documentElement.classList.contains("dark");
    };
    expect(run()).toBe(false);
    localStorage.setItem("ynara.theme", JSON.stringify({ state: { theme: "dark" } }));
    expect(run()).toBe(true);
    localStorage.clear();
    document.documentElement.className = "";
  });
});
