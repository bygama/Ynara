import { describe, expect, it } from "vitest";

import {
  PasswordChangeRequestSchema,
  PasswordForgotRequestSchema,
  PasswordResetRequestSchema,
  PasswordSetRequestSchema,
  RevokeOtherSessionsRequestSchema,
  SignupRequestSchema,
} from "./auth";

const EMAIL = "persona@ejemplo.com";

describe("contraseña del alta y del cambio", () => {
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

  it("el cambio por código usa la misma regla", () => {
    const parse = (newPassword: string) =>
      PasswordResetRequestSchema.safeParse({ email: EMAIL, code: "ABCD2345", newPassword }).success;
    expect(parse("abcdefg12")).toBe(false);
    expect(parse("nueva-clave-77")).toBe(true);
  });
});

describe("contraseña con la sesión iniciada", () => {
  it("la nueva sigue la regla del alta; la actual, solo que no venga vacía", () => {
    const parse = (currentPassword: string, newPassword: string) =>
      PasswordChangeRequestSchema.safeParse({ currentPassword, newPassword }).success;
    expect(parse("x", "nueva-clave-77")).toBe(true);
    expect(parse("", "nueva-clave-77")).toBe(false);
    expect(parse("vieja-clave-11", "corta-1")).toBe(false);
  });

  it("crearla pide el token de Google, con el tope del backend", () => {
    const parse = (googleCredential: string, newPassword = "nueva-clave-77") =>
      PasswordSetRequestSchema.safeParse({ googleCredential, newPassword }).success;
    expect(parse("id-token")).toBe(true);
    expect(parse("")).toBe(false);
    expect(parse("x".repeat(8193))).toBe(false);
    expect(parse("id-token", "sinnumeros-largos")).toBe(false);
  });
});

describe("PasswordForgotRequestSchema", () => {
  it("recorta el espacio que deja el autocompletado", () => {
    expect(PasswordForgotRequestSchema.parse({ email: ` ${EMAIL} ` })).toEqual({ email: EMAIL });
  });
});

describe("PasswordResetRequestSchema — código", () => {
  const parse = (code: string) =>
    PasswordResetRequestSchema.safeParse({ email: EMAIL, code, newPassword: "nueva-clave-77" })
      .success;

  it("acepta minúsculas, guiones y espacios, que el backend normaliza", () => {
    expect(parse("ABCD2345")).toBe(true);
    expect(parse("abcd-2345")).toBe(true);
    expect(parse(" ABCD 2345 ")).toBe(true);
  });

  it("rechaza lo que no está en `RESET_CODE_ALPHABET` (sin 0, O, 1, I ni L)", () => {
    for (const char of ["0", "O", "1", "I", "L"]) {
      expect(parse(`ABC${char}2345`)).toBe(false);
    }
  });

  it("rechaza 7 y 9 caracteres", () => {
    expect(parse("ABCD234")).toBe(false);
    expect(parse("ABCD23456")).toBe(false);
  });
});

describe("RevokeOtherSessionsRequestSchema", () => {
  it("pide el refresh de esta sesión, con el tope del backend", () => {
    const parse = (body: object) => RevokeOtherSessionsRequestSchema.safeParse(body).success;
    expect(parse({ refreshToken: "a".repeat(8192) })).toBe(true);
    expect(parse({ refreshToken: "a".repeat(8193) })).toBe(false);
    expect(parse({ refreshToken: "" })).toBe(false);
    expect(parse({})).toBe(false);
  });
});

describe("código de invitación", () => {
  it("no admite el carácter nulo", () => {
    const accepts = (inviteCode: string) =>
      SignupRequestSchema.safeParse({
        email: "ana@example.com",
        password: "clave-sintetica-123",
        inviteCode,
      }).success;
    expect(accepts("ABC-123")).toBe(true);
    expect(accepts("ABC\0-1")).toBe(false);
  });
});
