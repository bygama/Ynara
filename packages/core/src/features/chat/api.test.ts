import { describe, expect, it } from "vitest";
import { ApiError } from "../../api";
import { extractErrorCode } from "./api";

// Fija el contrato real de errores del chat (ver packages/shared-schemas/src/chat-copy.ts):
// el backend no manda la clave `error`, así que con respuestas reales no hay código.
describe("extractErrorCode", () => {
  it("devuelve undefined con el 4xx de FastAPI ({ detail: string })", () => {
    expect(extractErrorCode({ detail: "sesion no encontrada" })).toBeUndefined();
    expect(
      extractErrorCode(new ApiError(409, { detail: "no se puede cambiar de modo" })),
    ).toBeUndefined();
  });

  it("devuelve el code del 404 de la sesión del chat ({ detail: { code } })", () => {
    expect(
      extractErrorCode({ detail: { code: "session_not_found", message: "sesion no encontrada" } }),
    ).toBe("session_not_found");
  });

  it("devuelve undefined con el 422 de validación ({ detail: [...] })", () => {
    expect(extractErrorCode({ detail: [{ loc: ["body", "text"], msg: "x" }] })).toBeUndefined();
  });

  it("devuelve undefined con el 500 de texto plano de mobile (el json() falla y queda null)", () => {
    expect(extractErrorCode(null)).toBeUndefined();
  });

  it("lee `error` cuando viene, como en el mock de MSW", () => {
    expect(extractErrorCode({ error: "validation", detail: "texto requerido" })).toBe("validation");
    expect(extractErrorCode(new ApiError(422, { error: "validation", detail: "x" }))).toBe(
      "validation",
    );
  });

  it("lee `detail.code` del 409 session_ended", () => {
    expect(
      extractErrorCode({ detail: { code: "session_ended", message: "La sesión terminó." } }),
    ).toBe("session_ended");
  });
});
