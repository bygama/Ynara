import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  api,
  configureApi,
  parseRetryAfter,
  SessionChangedError,
  tryRefreshSession,
} from "./client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("api client — refresh single-flight y 401", () => {
  afterEach(() => {
    configureApi({
      baseUrl: "http://localhost:8080",
      getToken: () => null,
      refreshSession: undefined,
      onUnauthorized: undefined,
      fetchImpl: (input, init) => fetch(input, init),
    });
  });

  it("deduplica refresh concurrente ante múltiples 401 y reintenta con el token nuevo", async () => {
    let currentToken = "expired-tok";
    const refreshSession = vi.fn(async () => {
      currentToken = "fresh-tok";
      return currentToken;
    });
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth === "Bearer fresh-tok") {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(401, { detail: "credenciales invalidas" });
    });

    configureApi({
      baseUrl: "http://api.test",
      getToken: () => currentToken,
      refreshSession,
      onUnauthorized,
      fetchImpl,
    });

    const [a, b] = await Promise.all([
      api.get<{ ok: boolean }>("/v1/a"),
      api.get<{ ok: boolean }>("/v1/b"),
    ]);

    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("dispara onUnauthorized cuando falla el refresh o el reintento sigue dando 401", async () => {
    const refreshSession = vi.fn(async () => null);
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async () => jsonResponse(401, { detail: "credenciales invalidas" }));

    configureApi({
      baseUrl: "http://api.test",
      getToken: () => "expired-tok",
      refreshSession,
      onUnauthorized,
      fetchImpl,
    });

    await expect(api.get("/v1/tasks")).rejects.toBeInstanceOf(ApiError);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("omite refresh y onUnauthorized en skipAuth o con Authorization explícito", async () => {
    const refreshSession = vi.fn(async () => "new-tok");
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(async () => jsonResponse(401, { detail: "credenciales invalidas" }));

    configureApi({
      baseUrl: "http://api.test",
      getToken: () => "tok",
      refreshSession,
      onUnauthorized,
      fetchImpl,
    });

    await expect(api.post("/v1/auth/token", {}, { skipAuth: true })).rejects.toBeInstanceOf(
      ApiError,
    );
    await expect(
      api.post("/v1/auth/logout", {}, { headers: { Authorization: "Bearer manual" } }),
    ).rejects.toBeInstanceOf(ApiError);

    expect(refreshSession).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe("api client — la renovación falla sin rechazar la sesión", () => {
  const onUnauthorized = vi.fn();
  let owner: string | null;
  let token: string;

  function setup(
    refreshSession: () => Promise<string | null>,
    fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = async () =>
      jsonResponse(401, {}),
  ) {
    configureApi({
      baseUrl: "http://api.test",
      getToken: () => token,
      getSessionOwner: () => owner,
      refreshSession,
      onUnauthorized,
      fetchImpl,
    });
  }

  beforeEach(() => {
    onUnauthorized.mockReset();
    owner = "a";
    token = "a1";
  });
  afterEach(() => {
    configureApi({
      baseUrl: "http://localhost:8080",
      getToken: () => null,
      getSessionOwner: undefined,
      refreshSession: undefined,
      onUnauthorized: undefined,
      fetchImpl: (input, init) => fetch(input, init),
    });
  });

  it.each([
    ["red caída", new TypeError("Failed to fetch")],
    ["429", new ApiError(429, {})],
    ["503", new ApiError(503, {})],
  ])("con %s, el pedido falla con ese error y la sesión sigue", async (_, failure) => {
    setup(async () => {
      throw failure;
    });
    await expect(api.get("/v1/tasks")).rejects.toBe(failure);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("con la sesión rechazada (`null`), avisa y falla con el 401", async () => {
    setup(async () => null);
    await expect(api.get("/v1/tasks")).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("dos pedidos en paralelo comparten la renovación y su fallo; la próxima es otra", async () => {
    const failure = new ApiError(503, {});
    const refreshSession = vi.fn(async (): Promise<string | null> => {
      throw failure;
    });
    setup(refreshSession);
    const results = await Promise.allSettled([api.get("/v1/a"), api.get("/v1/b")]);
    expect(results.map((r) => r.status === "rejected" && r.reason)).toEqual([failure, failure]);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await expect(tryRefreshSession()).rejects.toBe(failure);
    expect(refreshSession).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["renueva", async () => "b1"],
    ["rechaza", async () => null],
    ["falla", () => Promise.reject(new ApiError(503, {}))],
  ])("si entra otra cuenta mientras se %s, el pedido no se repite ni cierra la nueva", async (_, end) => {
    const fetchImpl = vi.fn(async () => jsonResponse(401, {}));
    setup(async () => {
      owner = "b";
      token = "b1";
      return end();
    }, fetchImpl);
    await expect(api.post("/v1/tasks", { title: "x" })).rejects.toBeInstanceOf(SessionChangedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("si la cuenta cambió antes de que vuelva el 401, ni siquiera renueva", async () => {
    const refreshSession = vi.fn(async () => "b2");
    setup(refreshSession, async () => {
      owner = "b";
      return jsonResponse(401, {});
    });
    await expect(api.get("/v1/tasks")).rejects.toBeInstanceOf(SessionChangedError);
    expect(refreshSession).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("si cambia durante el reintento, el segundo 401 tampoco cierra la nueva", async () => {
    let calls = 0;
    setup(
      async () => "a2",
      async () => {
        calls += 1;
        if (calls === 2) owner = "b";
        return jsonResponse(401, {});
      },
    );
    await expect(api.get("/v1/tasks")).rejects.toBeInstanceOf(SessionChangedError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it.each([
    ["bien", 200],
    ["con un error", 500],
  ])("si la respuesta llega %s cuando ya hay otra cuenta, no se entrega", async (_, status) => {
    setup(
      async () => null,
      async () => {
        owner = "b";
        return jsonResponse(status, { display_name: "Ana" });
      },
    );
    await expect(api.patch("/v1/users/me", {})).rejects.toBeInstanceOf(SessionChangedError);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("la respuesta de un pedido con su propio token, o público, llega igual", async () => {
    setup(
      async () => null,
      async () => {
        owner = owner === "a" ? "b" : "a";
        return jsonResponse(200, { ok: true });
      },
    );
    await expect(
      api.post("/v1/auth/logout", {}, { headers: { Authorization: "Bearer a1" } }),
    ).resolves.toEqual({ ok: true });
    await expect(api.post("/v1/auth/token", {}, { skipAuth: true })).resolves.toEqual({ ok: true });
  });

  it("la que trae tokens nuevos también, para poder revocarlos; su error no", async () => {
    let status = 200;
    setup(
      async () => null,
      async () => {
        owner = "b";
        return jsonResponse(status, { access_token: "a2" });
      },
    );
    const change = () => api.post("/v1/auth/password/change", {}, { changesSession: true });
    await expect(change()).resolves.toEqual({ access_token: "a2" });
    owner = "a";
    status = 403;
    await expect(change()).rejects.toBeInstanceOf(SessionChangedError);
  });

  it("si el reintento da 401 y la sesión ya tiene otro token, prueba con ese", async () => {
    const sent: (string | null)[] = [];
    setup(
      async () => {
        token = "a2";
        return token;
      },
      async (_url, init) => {
        const auth = new Headers(init?.headers).get("Authorization");
        sent.push(auth);
        return auth === "Bearer a3" ? jsonResponse(200, { ok: true }) : jsonResponse(401, {});
      },
    );
    onUnauthorized.mockImplementation(async (rejected: string | null) => {
      expect(rejected).toBe("a2");
      token = "a3";
    });
    await expect(api.get("/v1/tasks")).resolves.toEqual({ ok: true });
    expect(sent).toEqual(["Bearer a1", "Bearer a2", "Bearer a3"]);
  });

  it("si los tokens siguen cambiando y rechazándose, no insiste para siempre", async () => {
    let n = 1;
    const fetchImpl = vi.fn(async () => jsonResponse(401, {}));
    setup(async () => null, fetchImpl);
    onUnauthorized.mockImplementation(() => {
      n += 1;
      token = `a${n}`;
    });
    await expect(api.get("/v1/tasks")).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("avisa cuándo está en camino un cambio de sesión: un 401 lo suspende hasta repetirlo", async () => {
    const steps: string[] = [];
    setup(
      async () => {
        steps.push("renueva");
        return "a2";
      },
      async (_url, init) => {
        steps.push("sale");
        return new Headers(init?.headers).get("Authorization") === "Bearer a2"
          ? jsonResponse(200, {})
          : jsonResponse(401, {});
      },
    );
    configureApi({ onSessionChange: (sending) => steps.push(sending ? "marca" : "suelta") });
    await api.post("/v1/auth/password/change", {}, { changesSession: true });
    configureApi({ onSessionChange: undefined });
    expect(steps).toEqual(["marca", "sale", "suelta", "renueva", "marca", "sale"]);
  });

  describe("un cambio de sesión que no contesta", () => {
    const steps: string[] = [];
    beforeEach(() => {
      vi.useFakeTimers();
      steps.length = 0;
    });
    afterEach(() => {
      vi.useRealTimers();
      configureApi({ onSessionChange: undefined });
    });
    const change = () =>
      api.post("/v1/auth/password/change", {}, { changesSession: true }).catch((e: unknown) => e);

    it("a los 30 s se corta como si no hubiera red, y suelta la marca", async () => {
      let signal: AbortSignal | null | undefined;
      setup(
        async () => null,
        (_url, init) => {
          signal = init?.signal;
          return new Promise(() => {});
        },
      );
      configureApi({ onSessionChange: (sending) => steps.push(sending ? "marca" : "suelta") });
      const result = change();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(steps).toEqual(["marca"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await result).toBeInstanceOf(TypeError);
      expect(steps).toEqual(["marca", "suelta"]);
      expect(signal?.aborted).toBe(true);
    });

    it("si se venció mientras renovaba la sesión, ya no sale", async () => {
      let renewed: (token: string) => void = () => {};
      const fetchImpl = vi.fn(async () => jsonResponse(401, {}));
      setup(
        () =>
          new Promise<string>((resolve) => {
            renewed = resolve;
          }),
        fetchImpl,
      );
      configureApi({ onSessionChange: (sending) => steps.push(sending ? "marca" : "suelta") });
      const result = change();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await result).toBeInstanceOf(TypeError);
      renewed("a2");
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(steps.at(-1)).toBe("suelta");
    });

    it("si contesta a tiempo no queda nada pendiente", async () => {
      setup(
        async () => null,
        async () => jsonResponse(200, { ok: true }),
      );
      expect(await change()).toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("un pedido con plazo que no contesta", () => {
    const onSessionChange = vi.fn();
    beforeEach(() => {
      vi.useFakeTimers();
      onSessionChange.mockReset();
    });
    afterEach(() => {
      vi.useRealTimers();
      configureApi({ onSessionChange: undefined });
    });
    const send = () =>
      api.patch("/v1/events/1", { title: "x" }, { timeoutMs: 5_000 }).catch((e: unknown) => e);

    it("al vencer se corta como si no hubiera red, sin avisar un cambio de sesión", async () => {
      let signal: AbortSignal | null | undefined;
      setup(
        async () => null,
        (_url, init) => {
          signal = init?.signal;
          return new Promise(() => {});
        },
      );
      configureApi({ onSessionChange });
      const done = vi.fn();
      const result = send().then((e) => {
        done();
        return e;
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBeInstanceOf(TypeError);
      expect(signal?.aborted).toBe(true);
      expect(onSessionChange).not.toHaveBeenCalled();
    });

    it("el plazo cubre el cuerpo de la respuesta y la renovación: vencido, ya no sale", async () => {
      let renewed: (token: string) => void = () => {};
      const fetchImpl = vi.fn(async () => jsonResponse(401, {}));
      setup(
        () =>
          new Promise<string>((resolve) => {
            renewed = resolve;
          }),
        fetchImpl,
      );
      const result = send();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toBeInstanceOf(TypeError);
      renewed("a2");
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      const body = new Response(new ReadableStream(), {
        headers: { "Content-Type": "application/json" },
      });
      setup(
        async () => null,
        async () => body,
      );
      const slow = send();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await slow).toBeInstanceOf(TypeError);
    });

    it("si contesta a tiempo no queda nada pendiente, y sin plazo no hay reloj ni señal", async () => {
      const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, {}));
      setup(async () => null, fetchImpl);
      expect(await send()).toEqual({});
      expect(vi.getTimerCount()).toBe(0);
      const timer = vi.spyOn(globalThis, "setTimeout");
      await api.patch("/v1/events/1", { title: "x" });
      expect(timer).not.toHaveBeenCalled();
      expect(fetchImpl.mock.lastCall?.[1]?.signal).toBeUndefined();
      timer.mockRestore();
    });
  });

  it("la cuenta nueva no hereda la renovación en curso de la anterior", async () => {
    let finish: (value: string) => void = () => {};
    const refreshSession = vi
      .fn<() => Promise<string | null>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce("b2");
    setup(refreshSession);
    const old = tryRefreshSession();
    owner = "b";
    await expect(tryRefreshSession()).resolves.toBe("b2");
    finish("a2");
    await expect(old).rejects.toBeInstanceOf(SessionChangedError);
    expect(refreshSession).toHaveBeenCalledTimes(2);
  });

  it("sin `getSessionOwner`, reintenta como siempre", async () => {
    setup(
      async () => "a2",
      async (_url, init) =>
        new Headers(init?.headers).get("Authorization") === "Bearer a2"
          ? jsonResponse(200, { ok: true })
          : jsonResponse(401, {}),
    );
    configureApi({ getSessionOwner: undefined });
    await expect(api.get("/v1/tasks")).resolves.toEqual({ ok: true });
  });
});

describe("api client — headers del error y Retry-After", () => {
  afterEach(() => {
    configureApi({
      baseUrl: "http://localhost:8080",
      getToken: () => null,
      refreshSession: undefined,
      onUnauthorized: undefined,
      fetchImpl: (input, init) => fetch(input, init),
    });
  });

  it("adjunta los headers de la respuesta al ApiError", async () => {
    configureApi({
      baseUrl: "http://api.test",
      fetchImpl: async () =>
        new Response(JSON.stringify({ detail: "demasiados intentos" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "3600" },
        }),
    });

    const error = await api.get("/v1/users/me/export").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).headers?.get("Retry-After")).toBe("3600");
  });

  it("delete manda el body como JSON y un 204 vuelve sin cuerpo", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    configureApi({ baseUrl: "http://api.test", fetchImpl });

    const result = await api.delete("/v1/users/me", { body: { password: "x" } });

    expect(result).toBe("");
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://api.test/v1/users/me",
      expect.objectContaining({ method: "DELETE", body: JSON.stringify({ password: "x" }) }),
    );
    const headers = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Headers;
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("delete sin body no manda cuerpo ni Content-Type", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    configureApi({ baseUrl: "http://api.test", fetchImpl });

    await api.delete("/v1/devices");

    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBeUndefined();
    expect((init.headers as Headers).has("Content-Type")).toBe(false);
  });

  it("un ApiError armado a mano no trae headers", () => {
    expect(new ApiError(500, null).headers).toBeNull();
  });

  it("parseRetryAfter entiende segundos y fecha HTTP, y descarta lo demás", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(120);
    expect(parseRetryAfter(" 3600 ", now)).toBe(3600);
    expect(parseRetryAfter("Sun, 29 Nov 2026 12:05:00 GMT", now)).toBe(300);
    expect(parseRetryAfter("Sun, 29 Nov 2026 11:00:00 GMT", now)).toBeNull();
    expect(parseRetryAfter("0", now)).toBeNull();
    expect(parseRetryAfter("pronto", now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });
});
