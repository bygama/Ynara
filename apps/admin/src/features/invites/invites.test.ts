import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import { ApiError } from "@/lib/api";
import { createInviteErrorCopy } from "./hooks/useInvites";
import { InviteCodeCreate } from "./schemas";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("InviteCodeCreate", () => {
  it("normaliza el código a mayúsculas sin espacios en los bordes", () => {
    expect(InviteCodeCreate.parse({ code: "  beta-unsam ", max_uses: 2 }).code).toBe("BETA-UNSAM");
  });

  it("sin código ni vencimiento es válido (el backend genera uno)", () => {
    expect(InviteCodeCreate.parse({ max_uses: 1 })).toEqual({ max_uses: 1 });
  });

  it.each([
    ["código corto", { code: "BETA-1", max_uses: 1 }],
    ["código con espacios", { code: "BETA UNSAM", max_uses: 1 }],
    ["cupo cero", { max_uses: 0 }],
    ["cupo arriba del tope", { max_uses: 10_001 }],
    ["vencimiento sin zona", { max_uses: 1, expires_at: "2026-12-31T00:00:00" }],
    [
      "vencimiento pasado",
      { max_uses: 1, expires_at: new Date(Date.now() - DAY_MS).toISOString() },
    ],
  ])("rechaza %s", (_name, body) => {
    expect(InviteCodeCreate.safeParse(body).success).toBe(false);
  });

  it("acepta un vencimiento a futuro con zona", () => {
    const expires_at = new Date(Date.now() + DAY_MS).toISOString();
    expect(InviteCodeCreate.parse({ max_uses: 1, expires_at }).expires_at).toBe(expires_at);
  });
});

describe("createInviteErrorCopy", () => {
  it("un ZodError muestra el mensaje del primer problema", () => {
    const result = InviteCodeCreate.safeParse({ code: "BETA-1", max_uses: 1 });
    expect(result.success).toBe(false);
    const error = (result as { error: ZodError }).error;
    expect(createInviteErrorCopy(error)).toBe("El código va de 8 a 32 letras, números o guiones.");
  });

  it.each([
    [409, "Ese código ya existe."],
    [422, "Revisá los datos"],
    [401, "Tu sesión de admin venció."],
    [500, "No pudimos crear el código."],
  ])("status %i → copy accionable", (status, expected) => {
    expect(createInviteErrorCopy(new ApiError(status, null))).toContain(expected);
  });

  it("un error que no es de la API cae al copy genérico", () => {
    expect(createInviteErrorCopy(new Error("red"))).toContain("No pudimos crear el código.");
  });
});
