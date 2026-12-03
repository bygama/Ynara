import { beforeEach, describe, expect, it, vi } from "vitest";

// Se mockea solo el `api` del cliente de core: `ApiError` y `parseRetryAfter` son los reales.
const post = vi.fn();
vi.mock("../../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api")>()),
  api: { post },
}));

const { ApiError } = await import("../../api");
const {
  PASSWORD_RESET_INVALID_CODE_COPY,
  PASSWORD_RESET_WEAK_PASSWORD_COPY,
  PASSWORD_RESET_RESEND_COOLDOWN_MS,
  passwordForgotErrorMessage,
  passwordForgotRetryDelayMs,
  passwordResetError,
  requestPasswordReset,
  resetPassword,
} = await import("./passwordReset");

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue("");
});

describe("requestPasswordReset", () => {
  it("POST /v1/auth/password/forgot con el mail, sin Bearer", async () => {
    await requestPasswordReset("persona@ejemplo.com");

    expect(post).toHaveBeenCalledWith(
      "/v1/auth/password/forgot",
      { email: "persona@ejemplo.com" },
      { skipAuth: true },
    );
  });
});

describe("resetPassword", () => {
  it("manda la contraseña nueva como new_password, sin Bearer", async () => {
    await resetPassword({
      email: "persona@ejemplo.com",
      code: "abcd-2345",
      newPassword: "nueva-clave-77",
    });

    expect(post).toHaveBeenCalledWith(
      "/v1/auth/password/reset",
      { email: "persona@ejemplo.com", code: "abcd-2345", new_password: "nueva-clave-77" },
      { skipAuth: true },
    );
  });

  it("propaga el error del backend", async () => {
    post.mockRejectedValue(new ApiError(400, { detail: "codigo invalido o vencido" }));

    await expect(
      resetPassword({ email: "a@b.co", code: "ABCD2345", newPassword: "nueva-clave-77" }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe("mensajes de error", () => {
  it("un 400 del cambio va al código, con el mismo texto haya o no cuenta", () => {
    expect(passwordResetError(new ApiError(400, null))).toEqual({
      field: "code",
      message: PASSWORD_RESET_INVALID_CODE_COPY,
    });
  });

  it("un 422 marca el campo de su `loc`", () => {
    const body = (field: string) => ({ detail: [{ type: "value_error", loc: ["body", field] }] });
    expect(passwordResetError(new ApiError(422, body("new_password")))).toEqual({
      field: "newPassword",
      message: PASSWORD_RESET_WEAK_PASSWORD_COPY,
    });
    expect(passwordResetError(new ApiError(422, body("code"))).field).toBe("code");
    expect(passwordResetError(new ApiError(422, body("email"))).field).toBe("form");
    expect(passwordResetError(new ApiError(422, null)).field).toBe("form");
  });

  it("un 429 dice cuánto esperar si viene el Retry-After", () => {
    const headers = new Headers({ "Retry-After": "120" });
    expect(passwordResetError(new ApiError(429, null, undefined, headers)).message).toContain(
      "en 2 minutos",
    );
    expect(passwordForgotErrorMessage(new ApiError(429, null))).toContain("más tarde");
  });

  it("un 503 avisa que no está disponible; otro error, el genérico", () => {
    expect(passwordForgotErrorMessage(new ApiError(503, null))).toContain("no está disponible");
    // En el cambio, el código puede haberse gastado: se sugiere pedir otro.
    expect(passwordResetError(new ApiError(503, null)).message).toContain("pedí otro");
    expect(passwordResetError(new Error("red")).field).toBe("form");
  });

  it("un 422 del pedido avisa que el mail no parece válido", () => {
    expect(passwordForgotErrorMessage(new ApiError(422, null))).toContain("Revisá el mail");
  });

  it("después de un 429 se espera lo que dice el Retry-After; si no, la espera normal", () => {
    const headers = new Headers({ "Retry-After": "900" });
    expect(passwordForgotRetryDelayMs(new ApiError(429, null, undefined, headers))).toBe(900_000);
    expect(passwordForgotRetryDelayMs(new ApiError(429, null))).toBe(
      PASSWORD_RESET_RESEND_COOLDOWN_MS,
    );
    expect(passwordForgotRetryDelayMs(new ApiError(503, null))).toBe(
      PASSWORD_RESET_RESEND_COOLDOWN_MS,
    );
  });
});
