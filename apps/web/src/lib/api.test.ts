import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";
import { api } from "./api";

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
