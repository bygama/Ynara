import { ApiError } from "@ynara/core/api";
import { describe, expect, it } from "vitest";
import { changePasswordError, revokeOthersErrorMessage, setPasswordError } from "./passwordErrors";

const limited = new ApiError(429, null, undefined, new Headers({ "Retry-After": "900" }));

describe("errores de la contraseña y las sesiones", () => {
  it("cambiar: la actual mal marca la actual, y una floja marca la nueva", () => {
    expect(changePasswordError(new ApiError(403, {}))).toEqual({
      field: "current",
      message: "Esa no es tu contraseña actual.",
    });
    expect(changePasswordError(new ApiError(422, {}))).toMatchObject({ field: "next" });
  });

  it("crear: Google no confirmó, o la nueva es floja", () => {
    expect(setPasswordError(new ApiError(403, {})).message).toMatch(/confirmar con Google/);
    expect(setPasswordError(new ApiError(422, {}))).toMatchObject({ field: "next" });
  });

  it("cerrar las otras: si no reconoce esta sesión, manda a entrar de nuevo", () => {
    expect(revokeOthersErrorMessage(new ApiError(403, null))).toMatch(/volvé a entrar/);
  });

  it("sin respuesta no afirma que no pasó nada: dice qué hacer si pide entrar de nuevo", () => {
    const lost = new TypeError("Failed to fetch");
    for (const message of [changePasswordError(lost).message, setPasswordError(lost).message]) {
      expect(message).toMatch(/no sé si llegó a guardarse/);
      expect(message).toMatch(/Si te pido entrar de nuevo, probá con la nueva/);
    }
    expect(revokeOthersErrorMessage(lost)).toMatch(/no sé si llegué a cerrarlas/);
    expect(revokeOthersErrorMessage(lost)).toMatch(/Si te pido entrar de nuevo/);
  });

  it("muchos intentos y no disponible se dicen igual en los tres", () => {
    for (const read of [
      (e: unknown) => changePasswordError(e).message,
      (e: unknown) => setPasswordError(e).message,
      revokeOthersErrorMessage,
    ]) {
      expect(read(limited)).toMatch(/en 15 minutos, como mucho/);
      expect(read(new ApiError(429, null))).toMatch(/en un rato/);
      expect(read(new ApiError(503, null))).toMatch(/no cambió nada/);
      // Sin saber qué pasó, no se afirma que no cambió nada.
      expect(read(new ApiError(500, null))).not.toMatch(/no cambió nada/);
    }
  });
});
