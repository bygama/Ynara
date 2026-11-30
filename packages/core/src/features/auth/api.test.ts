import { beforeEach, describe, expect, it, vi } from "vitest";

// Mockeamos el cliente HTTP de core para verificar el armado del request de
// logout (endpoint + Bearer + body vacío), no la red.
const post = vi.fn();
vi.mock("../../api", () => ({ api: { post } }));

const { logOut, register } = await import("./api");

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(undefined);
});

describe("logOut", () => {
  it("POST /v1/auth/logout con el Bearer del token y body vacío", async () => {
    await logOut("t1");

    // Bearer explícito (el caller suele resetear el user store en el mismo tick,
    // así que el cliente no puede tomar el token del store). Body vacío: la
    // family-revocation usa el `sid` del access, no manda el refresh token.
    expect(post).toHaveBeenCalledWith(
      "/v1/auth/logout",
      {},
      { headers: { Authorization: "Bearer t1" } },
    );
  });

  it("propaga el throw si el backend falla (el caller lo trata como best-effort)", async () => {
    post.mockRejectedValue(new Error("network"));

    await expect(logOut("t1")).rejects.toThrow();
  });
});

describe("register", () => {
  it("manda invite_code sin espacios solo si trae algo", async () => {
    const now = "2026-12-10T12:00:00Z";
    post.mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000001",
      email: "a@example.com",
      display_name: null,
      is_ephemeral: false,
      onboarding_completed: false,
      retention_sensitive_days: 180,
      created_at: now,
      updated_at: now,
    });

    await register({ email: "a@example.com", password: "supersecreta1", inviteCode: " BETA-1 " });
    await register({ email: "a@example.com", password: "supersecreta1", inviteCode: "   " });

    expect(post).toHaveBeenNthCalledWith(
      1,
      "/v1/auth/register",
      { email: "a@example.com", password: "supersecreta1", invite_code: "BETA-1" },
      { skipAuth: true },
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/v1/auth/register",
      { email: "a@example.com", password: "supersecreta1" },
      { skipAuth: true },
    );
  });
});
