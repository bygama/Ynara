import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";
import { ApiError, api, notifyUnauthorized, SessionChangedError } from "./api";
import { markSessionChange, SESSION_CHANGE_WAIT_MS, sessionChangeSettled } from "./sessionChange";

// Mock de fetch que devuelve un JSON 200 y captura los headers del request.
function mockFetch() {
  return vi.fn(async (..._args: unknown[]) => ({
    ok: true,
    status: 200,
    headers: {
      get: (k: string) => (k.toLowerCase() === "content-type" ? "application/json" : null),
    },
    json: async () => ({ ok: true }),
    text: async () => "",
  }));
}

function authHeaderOf(fetchMock: ReturnType<typeof mockFetch>): string | null {
  const init = fetchMock.mock.calls[0]?.[1] as { headers: Headers } | undefined;
  return init?.headers.get("Authorization") ?? null;
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("api — inyección de auth (Bearer)", () => {
  let fetchMock: ReturnType<typeof mockFetch>;

  beforeEach(() => {
    useUserStore.getState().reset();
    fetchMock = mockFetch();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useUserStore.getState().reset();
  });

  it("adjunta Authorization: Bearer cuando hay token en el store", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-123" });
    await api.get("/v1/sessions");
    expect(authHeaderOf(fetchMock)).toBe("Bearer tok-123");
  });

  it("no adjunta Authorization si no hay token", async () => {
    await api.get("/v1/health");
    expect(authHeaderOf(fetchMock)).toBeNull();
  });

  it("respeta skipAuth aunque haya token (endpoints públicos)", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-123" });
    await api.post("/v1/auth/token", { email: "a@b.com" }, { skipAuth: true });
    expect(authHeaderOf(fetchMock)).toBeNull();
  });

  it("NO manda el Bearer a un host ajeno (perímetro)", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-123" });
    await api.get("https://evil.example.com/steal");
    expect(authHeaderOf(fetchMock)).toBeNull();
  });

  it("rota el refresh token en 401, actualiza el store y reintenta el request", async () => {
    useUserStore.getState().setAuth({
      userId: "u1",
      token: "tok-viejo",
      refreshToken: "rt-1",
    });

    const rotatingFetch = vi.fn(async (url: string, init?: { headers?: Headers }) => {
      if (url.endsWith("/v1/auth/refresh")) {
        return jsonRes(200, {
          access_token: "tok-nuevo",
          token_type: "bearer",
          refresh_token: "rt-2",
        });
      }
      const auth = init?.headers?.get("Authorization");
      if (auth === "Bearer tok-nuevo") {
        return jsonRes(200, { items: [] });
      }
      return jsonRes(401, { detail: "credenciales invalidas" });
    });
    vi.stubGlobal("fetch", rotatingFetch);

    const data = await api.get<{ items: unknown[] }>("/v1/tasks");
    expect(data).toEqual({ items: [] });
    expect(useUserStore.getState().token).toBe("tok-nuevo");
    expect(useUserStore.getState().refreshToken).toBe("rt-2");
  });

  it("en 401 adopta la sesión que otra pestaña ya renovó, sin gastar el refresh viejo", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-viejo", refreshToken: "rt-1" });
    // Otra pestaña renovó y guardó; acá todavía no llegó el evento `storage`.
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({
        state: { userId: "u1", token: "tok-otra", refreshToken: "rt-2" },
        version: 0,
      }),
    );

    const fetchSpy = vi.fn(async (url: string, init?: { headers?: Headers }) => {
      if (url.endsWith("/v1/auth/refresh")) return jsonRes(200, {});
      if (init?.headers?.get("Authorization") === "Bearer tok-otra") {
        return jsonRes(200, { items: [] });
      }
      return jsonRes(401, { detail: "credenciales invalidas" });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const data = await api.get<{ items: unknown[] }>("/v1/tasks");
    expect(data).toEqual({ items: [] });
    expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith("/v1/auth/refresh"))).toBe(
      false,
    );
    expect(useUserStore.getState().refreshToken).toBe("rt-2");
  });

  it.each([
    ["sale bien", () => jsonRes(200, { access_token: "tok-tarde", refresh_token: "rt-tarde" })],
    ["falla", () => jsonRes(401, { detail: "no" })],
  ])("si la sesión cambió mientras renovaba y la renovación %s, manda la nueva", async (_, reply) => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-viejo", refreshToken: "rt-1" });
    const seen: (string | null)[] = [];
    const fetchSpy = vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith("/v1/auth/refresh")) {
        // Lo que hace el cambio de contraseña, en el medio.
        useUserStore.getState().setTokens({ token: "tok-nuevo", refreshToken: "rt-nuevo" });
        return reply();
      }
      seen.push(new Headers(init?.headers).get("Authorization"));
      return seen.length === 1 ? jsonRes(401, {}) : jsonRes(200, { ok: true });
    });
    vi.stubGlobal("fetch", fetchSpy);

    await api.get("/v1/sessions");

    expect(seen).toEqual(["Bearer tok-viejo", "Bearer tok-nuevo"]);
    expect(useUserStore.getState()).toMatchObject({ token: "tok-nuevo", refreshToken: "rt-nuevo" });
  });

  it("si cerró sesión mientras renovaba, no la revive", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-viejo", refreshToken: "rt-1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        if (!String(input).endsWith("/v1/auth/refresh")) return jsonRes(401, {});
        useUserStore.getState().reset();
        return jsonRes(200, { access_token: "tok-tarde", refresh_token: "rt-tarde" });
      }),
    );

    await expect(api.get("/v1/sessions")).rejects.toBeTruthy();

    expect(useUserStore.getState().token).toBeNull();
  });

  it("limpia la sesión local ante 401 sin refresh token", async () => {
    useUserStore.getState().setAuth({ userId: "u1", token: "tok-muerto" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonRes(401, { detail: "credenciales invalidas" })),
    );

    await expect(api.get("/v1/tasks")).rejects.toThrow();
    expect(useUserStore.getState().token).toBeNull();
  });
});

describe("api — de quién es la sesión y cuándo se pierde", () => {
  const signIn = (who: string) =>
    useUserStore.getState().setAuth({ userId: who, token: `${who}1`, refreshToken: `${who}-r1` });
  /** Lo que otra pestaña dejó guardado; acá todavía no llegó el evento `storage`. */
  const otherTabSaves = (who: string | null, n: number) =>
    localStorage.setItem(
      "ynara.user",
      JSON.stringify({
        state: {
          userId: who,
          token: who && `${who}${n}`,
          refreshToken: who && `${who}-r${n}`,
        },
        version: 0,
      }),
    );

  /** El servidor: `valid` es el access que acepta; la renovación contesta lo que diga `refresh`. */
  function server(valid: string, refresh: () => Response | Promise<Response>) {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        if (String(input).endsWith("/v1/auth/refresh")) return refresh();
        const auth = new Headers(init?.headers).get("Authorization");
        seen.push(auth);
        return auth === `Bearer ${valid}` ? jsonRes(200, { ok: true }) : jsonRes(401, {});
      }),
    );
    return seen;
  }
  const tokens = (who: string, n: number) =>
    jsonRes(200, {
      access_token: `${who}${n}`,
      refresh_token: `${who}-r${n}`,
      token_type: "bearer",
    });

  beforeEach(() => {
    localStorage.clear();
    useUserStore.getState().reset();
    signIn("a");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    useUserStore.getState().reset();
  });

  it.each([
    ["sin red", () => Promise.reject(new TypeError("Failed to fetch")), TypeError],
    ["con 429", () => jsonRes(429, {}), ApiError],
    ["con 503", () => jsonRes(503, {}), ApiError],
  ])("si la renovación falla %s, conserva la sesión", async (_, refresh, kind) => {
    server("nadie", refresh);
    const error = await api.get("/v1/tasks").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(kind);
    expect(error).not.toMatchObject({ status: 401 });
    expect(useUserStore.getState()).toMatchObject({ token: "a1", refreshToken: "a-r1" });
  });

  it("si la renovación da 401, la cierra", async () => {
    server("nadie", () => jsonRes(401, {}));
    await expect(api.get("/v1/tasks")).rejects.toMatchObject({ status: 401 });
    expect(useUserStore.getState().token).toBeNull();
  });

  it("si en el medio entra otra cuenta acá, el pedido no sale con su token", async () => {
    const seen = server("b1", () => {
      useUserStore.getState().reset();
      signIn("b");
      return tokens("a", 2);
    });
    await expect(api.post("/v1/tasks", { title: "de A" })).rejects.toBeInstanceOf(
      SessionChangedError,
    );
    expect(seen).toEqual(["Bearer a1"]);
    expect(useUserStore.getState()).toMatchObject({ userId: "b", token: "b1" });
  });

  it.each([
    ["antes de renovar", true],
    ["mientras renueva", false],
  ])("si entra otra cuenta en otra pestaña %s, tampoco", async (_, early) => {
    const seen = server("b1", () => {
      otherTabSaves("b", 1);
      return tokens("a", 2);
    });
    if (early) otherTabSaves("b", 1);
    await expect(api.post("/v1/tasks", { title: "de A" })).rejects.toBeInstanceOf(
      SessionChangedError,
    );
    expect(seen).toEqual(["Bearer a1"]);
    expect(useUserStore.getState()).toMatchObject({ userId: "b", token: "b1" });
  });

  it.each([
    ["acá", () => useUserStore.getState().setTokens({ token: "a2", refreshToken: "a-r2" })],
    ["en otra pestaña", () => otherTabSaves("a", 2)],
  ])("con la contraseña cambiándose %s, espera los tokens nuevos", async (_, save) => {
    const seen = server("a2", () => jsonRes(401, {}));
    markSessionChange(true);
    const request = api.get("/v1/tasks");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(useUserStore.getState().token).toBe("a1");
    save();
    markSessionChange(false);
    await expect(request).resolves.toEqual({ ok: true });
    expect(seen).toEqual(["Bearer a1", "Bearer a2"]);
  });

  /** Otra pestaña: su propia copia del módulo sobre el mismo `localStorage`. */
  async function otherTab() {
    vi.resetModules();
    return import("./sessionChange");
  }

  it("si la otra pestaña se cerró en el medio del cambio, la espera igual se corta", async () => {
    vi.useFakeTimers();
    server("nadie", () => jsonRes(401, {}));
    localStorage.setItem("ynara.session-change.x", String(Date.now() + SESSION_CHANGE_WAIT_MS));
    let done = false;
    const request = api
      .get("/v1/tasks")
      .catch((e: unknown) => e)
      .finally(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(SESSION_CHANGE_WAIT_MS - 1000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await request).toMatchObject({ status: 401 });
    expect(useUserStore.getState().token).toBeNull();
    expect(localStorage.getItem("ynara.session-change.x")).toBeNull();
  });

  it("un cambio lento en otra pestaña se espera mientras siga en camino", async () => {
    vi.useFakeTimers();
    const seen = server("a2", () => jsonRes(401, {}));
    const other = await otherTab();
    other.markSessionChange(true);
    const request = api.get("/v1/tasks");
    await vi.advanceTimersByTimeAsync(SESSION_CHANGE_WAIT_MS * 3);
    expect(useUserStore.getState().token).toBe("a1");
    otherTabSaves("a", 2);
    other.markSessionChange(false);
    await vi.advanceTimersByTimeAsync(500);
    await expect(request).resolves.toEqual({ ok: true });
    expect(seen).toEqual(["Bearer a1", "Bearer a2"]);
  });

  it("con dos cambios a la vez, el que termina no suelta la espera del otro", async () => {
    const other = await otherTab();
    markSessionChange(true);
    other.markSessionChange(true);
    markSessionChange(false);
    let settled = false;
    const wait = sessionChangeSettled().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(settled).toBe(false);
    other.markSessionChange(false);
    await wait;
  });

  it("el propio cambio no se espera a sí mismo si su pedido da 401", async () => {
    server("nadie", () => jsonRes(401, {}));
    const start = Date.now();
    await expect(
      api.post("/v1/auth/password/change", {}, { changesSession: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(Date.now() - start).toBeLessThan(1000);
    expect(useUserStore.getState().token).toBeNull();
  });

  it.each([
    ["acá", () => useUserStore.getState().setTokens({ token: "a3", refreshToken: "a-r3" })],
    ["en otra pestaña", () => otherTabSaves("a", 3)],
  ])("si el cambio corta el token recién renovado, espera el de %s y no cierra", async (_, save) => {
    const seen = server("a3", () => tokens("a", 2));
    markSessionChange(true);
    const request = api.get("/v1/tasks");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(useUserStore.getState().token).toBe("a2");
    save();
    markSessionChange(false);
    await expect(request).resolves.toEqual({ ok: true });
    expect(seen).toEqual(["Bearer a1", "Bearer a2", "Bearer a3"]);
  });

  it("quien avisa de un token que ya no es el de la sesión no la cierra", async () => {
    await notifyUnauthorized("a0");
    expect(useUserStore.getState().token).toBe("a1");
    await notifyUnauthorized("a1");
    expect(useUserStore.getState().token).toBeNull();
  });
});
