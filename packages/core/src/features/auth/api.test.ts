import { beforeEach, describe, expect, it, vi } from "vitest";

// Mockeamos el cliente HTTP de core para verificar el armado del request de
// logout (endpoint + Bearer + body vacío), no la red.
const post = vi.fn();
const get = vi.fn();
vi.mock("../../api", () => ({ api: { post, get } }));

const {
  changePassword,
  logInWithGoogle,
  logOut,
  register,
  requestPasswordChallenge,
  revokeOtherSessions,
  setPassword,
  signUp,
  SignupLoginError,
} = await import("./api");
const { GoogleSignInIncompleteError } = await import("./google");

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(undefined);
  get.mockReset();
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

describe("contraseña y sesiones con la sesión iniciada", () => {
  const TOKENS = { access_token: "a2", token_type: "bearer", refresh_token: "r2" };

  it("cambiarla manda las dos en snake_case y con el Bearer de la sesión", async () => {
    post.mockResolvedValue(TOKENS);

    const tokens = await changePassword({
      currentPassword: "vieja-clave-11",
      newPassword: "nueva-clave-77",
    });

    // Sin `skipAuth`: el cliente adjunta el Bearer.
    expect(post.mock.calls).toEqual([
      [
        "/v1/auth/password/change",
        { current_password: "vieja-clave-11", new_password: "nueva-clave-77" },
        { changesSession: true },
      ],
    ]);
    expect(tokens).toEqual(TOKENS);
  });

  it("crearla pide el desafío y manda la credencial de Google", async () => {
    post.mockResolvedValueOnce({ nonce: "n1" }).mockResolvedValueOnce(TOKENS);

    expect(await requestPasswordChallenge()).toEqual({ nonce: "n1" });
    expect(
      await setPassword({ googleCredential: "id-token", newPassword: "nueva-clave-77" }),
    ).toEqual(TOKENS);
    expect(post.mock.calls).toEqual([
      ["/v1/auth/password/set/challenge", {}],
      [
        "/v1/auth/password/set",
        { google_credential: "id-token", new_password: "nueva-clave-77" },
        { changesSession: true },
      ],
    ]);
  });

  it("cerrar las otras sesiones devuelve los tokens nuevos; sin refresh no los acepta", async () => {
    post.mockResolvedValueOnce(TOKENS);
    expect(await revokeOtherSessions("r1")).toEqual(TOKENS);
    expect(post).toHaveBeenCalledWith(
      "/v1/auth/sessions/revoke-others",
      { refresh_token: "r1" },
      { changesSession: true },
    );

    post.mockResolvedValueOnce({ access_token: "a2", token_type: "bearer", refresh_token: null });
    await expect(revokeOtherSessions("r1")).rejects.toThrow();
  });
});

const NOW = "2026-12-10T12:00:00Z";
const USER_OUT = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "a@example.com",
  display_name: null,
  is_ephemeral: false,
  onboarding_completed: false,
  retention_sensitive_days: 180,
  created_at: NOW,
  updated_at: NOW,
};

describe("register", () => {
  it("manda invite_code sin espacios solo si trae algo", async () => {
    post.mockResolvedValue(USER_OUT);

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

describe("signUp", () => {
  it("si el alta sale bien y el login falla, tira SignupLoginError con la causa", async () => {
    const network = new Error("network");
    post.mockResolvedValueOnce(USER_OUT).mockRejectedValueOnce(network);

    const result = signUp({
      email: "a@example.com",
      password: "supersecreta1",
      inviteCode: "BETA-123",
    });

    await expect(result).rejects.toBeInstanceOf(SignupLoginError);
    await expect(result).rejects.toMatchObject({ cause: network });
  });

  it("si falla el alta, propaga ese error tal cual (no es SignupLoginError)", async () => {
    const rejected = new Error("403");
    post.mockRejectedValueOnce(rejected);

    await expect(signUp({ email: "a@example.com", password: "supersecreta1" })).rejects.toBe(
      rejected,
    );
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe("logInWithGoogle", () => {
  const TOKENS = { access_token: "acc-1", token_type: "bearer", refresh_token: "ref-1" };

  it("manda la credencial sin Bearer y pide el me con el access nuevo", async () => {
    post.mockResolvedValue({ ...TOKENS, account_linked: true });
    get.mockResolvedValue(USER_OUT);

    const result = await logInWithGoogle("id-token-sintetico");

    expect(post).toHaveBeenCalledWith(
      "/v1/auth/google",
      { credential: "id-token-sintetico" },
      { skipAuth: true },
    );
    expect(get).toHaveBeenCalledWith("/v1/auth/me", {
      headers: { Authorization: "Bearer acc-1" },
    });
    expect(result).toMatchObject({
      userId: USER_OUT.id,
      token: "acc-1",
      refreshToken: "ref-1",
      accountLinked: true,
    });
    expect(result.user.email).toBe(USER_OUT.email);
  });

  it("account_linked ausente cuenta como false", async () => {
    post.mockResolvedValue(TOKENS);
    get.mockResolvedValue(USER_OUT);

    expect((await logInWithGoogle("id-token-sintetico")).accountLinked).toBe(false);
  });

  it("si el me falla después de unir, el error conserva account_linked", async () => {
    post.mockResolvedValue({ ...TOKENS, account_linked: true });
    get.mockRejectedValue(new Error("red"));

    const error = await logInWithGoogle("id-token-sintetico").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GoogleSignInIncompleteError);
    expect((error as InstanceType<typeof GoogleSignInIncompleteError>).accountLinked).toBe(true);
  });

  it("si el backend rechaza el token no pide el me", async () => {
    post.mockRejectedValue(new Error("409"));

    await expect(logInWithGoogle("id-token-sintetico")).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});
