import { describe, expect, it } from "vitest";

import { SignupRequestSchema } from "./auth";

const EMAIL = "persona@ejemplo.com";

describe("contraseña del alta", () => {
  it("pide 10 caracteres, como `PASSWORD_MIN_LENGTH` del backend", () => {
    expect(SignupRequestSchema.safeParse({ email: EMAIL, password: "abcdefg12" }).success).toBe(
      false,
    );
    expect(SignupRequestSchema.safeParse({ email: EMAIL, password: "abcdefgh12" }).success).toBe(
      true,
    );
  });

  it("pide letras y números, también con letras con tilde", () => {
    const parse = (password: string) =>
      SignupRequestSchema.safeParse({ email: EMAIL, password }).success;
    expect(parse("solamenteletras")).toBe(false);
    expect(parse("1234567890")).toBe(false);
    expect(parse("ñandúñandú1")).toBe(true);
  });
});
