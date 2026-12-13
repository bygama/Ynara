import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../../api", async () => {
  class ApiError extends Error {
    constructor(
      readonly status: number,
      readonly body: unknown,
    ) {
      super(`HTTP ${status}`);
    }
  }
  return { ApiError, api: { get, post, delete: del } };
});

const {
  apiErrorCode,
  connectGoogleCalendar,
  disconnectGoogleCalendar,
  fetchGoogleCalendarState,
  googleCalendarErrorMessage,
  isEventReadOnlyError,
  isNoRefreshTokenError,
  syncGoogleCalendar,
} = await import("./api");
const { ApiError } = await import("../../api");

const STATE = {
  available: true,
  connected: true,
  status: "connected",
  last_synced_at: "2026-12-14T10:00:00-03:00",
  imported_count: 4,
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  del.mockReset();
});

describe("llamadas", () => {
  it("el estado se pide con el token del draft cuando hay uno (onboarding)", async () => {
    get.mockResolvedValue(STATE);
    const state = await fetchGoogleCalendarState("tok");
    expect(get).toHaveBeenCalledWith("/v1/integrations/google-calendar", {
      headers: { Authorization: "Bearer tok" },
    });
    expect(state.imported_count).toBe(4);
  });

  it("sin token explícito no pisa el de la sesión", async () => {
    get.mockResolvedValue(STATE);
    await fetchGoogleCalendarState();
    expect(get).toHaveBeenCalledWith("/v1/integrations/google-calendar", {});
  });

  it("conectar manda solo el código", async () => {
    post.mockResolvedValue(STATE);
    await connectGoogleCalendar("4/abc", "tok");
    expect(post).toHaveBeenCalledWith(
      "/v1/integrations/google-calendar",
      { code: "4/abc" },
      { headers: { Authorization: "Bearer tok" } },
    );
  });

  it("sincronizar y desconectar usan sus rutas", async () => {
    post.mockResolvedValue(STATE);
    del.mockResolvedValue(undefined);
    await syncGoogleCalendar();
    await disconnectGoogleCalendar();
    expect(post).toHaveBeenCalledWith("/v1/integrations/google-calendar/sync", undefined, {});
    expect(del).toHaveBeenCalledWith("/v1/integrations/google-calendar", {});
  });

  it("un estado con forma rota falla en el cliente", async () => {
    get.mockResolvedValue({ available: true });
    await expect(fetchGoogleCalendarState()).rejects.toThrow();
  });
});

describe("errores", () => {
  it("lee el code de {detail:{code}}, de {code} y de un detail que es el código", () => {
    expect(apiErrorCode(new ApiError(400, { detail: { code: "invalid_code" } }))).toBe(
      "invalid_code",
    );
    expect(apiErrorCode(new ApiError(400, { code: "invalid_code" }))).toBe("invalid_code");
    expect(apiErrorCode(new ApiError(400, { detail: "no_refresh_token" }))).toBe(
      "no_refresh_token",
    );
    expect(apiErrorCode(new Error("x"))).toBeNull();
  });

  it("distingue no_refresh_token y event_read_only por status y code", () => {
    expect(isNoRefreshTokenError(new ApiError(400, { detail: { code: "no_refresh_token" } }))).toBe(
      true,
    );
    expect(isNoRefreshTokenError(new ApiError(400, { detail: { code: "invalid_code" } }))).toBe(
      false,
    );
    expect(isEventReadOnlyError(new ApiError(409, { detail: { code: "event_read_only" } }))).toBe(
      true,
    );
    expect(isEventReadOnlyError(new ApiError(409, { detail: "otra cosa" }))).toBe(false);
  });

  it("copy por motivo", () => {
    expect(
      googleCalendarErrorMessage(new ApiError(422, { detail: { code: "calendar_scope_missing" } })),
    ).toMatch(/permiso/);
    expect(googleCalendarErrorMessage(new ApiError(502, {}))).toMatch(/Google no respondió/);
    expect(googleCalendarErrorMessage(new ApiError(429, {}))).toMatch(/muchos intentos/);
    expect(googleCalendarErrorMessage(new Error("x"))).toMatch(/Algo no anduvo/);
  });
});
