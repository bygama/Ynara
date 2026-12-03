import { describe, expect, it } from "vitest";
import { ApiError } from "../../api";
import {
  GOOGLE_ACCOUNT_LINKED_COPY,
  GOOGLE_SIGN_IN_CONFLICT_COPY,
  GOOGLE_SIGN_IN_ERROR_CODES,
  GoogleSignInIncompleteError,
  googleSignInErrorCode,
  googleSignInErrorMessage,
} from "./google";

const conflict = (code: unknown) =>
  new ApiError(409, { detail: { code, message: "respaldo del backend" } });

describe("googleSignInErrorCode", () => {
  it.each(GOOGLE_SIGN_IN_ERROR_CODES)("reconoce el 409 %s", (code) => {
    expect(googleSignInErrorCode(conflict(code))).toBe(code);
    expect(googleSignInErrorMessage(conflict(code))).toBe(GOOGLE_SIGN_IN_CONFLICT_COPY[code]);
  });

  it("ignora otros status, otros shapes y códigos desconocidos", () => {
    expect(googleSignInErrorCode(new ApiError(403, { detail: { code: "x" } }))).toBeNull();
    expect(googleSignInErrorCode(new ApiError(409, { detail: "texto" }))).toBeNull();
    expect(googleSignInErrorCode(conflict("otro_codigo"))).toBeNull();
    expect(googleSignInErrorCode(new Error("red"))).toBeNull();
  });
});

describe("googleSignInErrorMessage", () => {
  it.each([401, 404, 429, 503])("tiene copy propio para el %i", (status) => {
    const message = googleSignInErrorMessage(new ApiError(status, { detail: "crudo" }));
    expect(message).not.toBe(googleSignInErrorMessage(new Error("red")));
    expect(message).not.toContain("crudo");
  });

  it("si el me falló después de unir, el copy avisa la unión", () => {
    const linked = googleSignInErrorMessage(new GoogleSignInIncompleteError(new Error("x"), true));
    const plain = googleSignInErrorMessage(new GoogleSignInIncompleteError(new Error("x"), false));
    expect(linked).toContain(GOOGLE_ACCOUNT_LINKED_COPY);
    expect(plain).not.toContain(GOOGLE_ACCOUNT_LINKED_COPY);
    // Un 401 del me no se confunde con un token de Google inválido.
    expect(
      googleSignInErrorMessage(new GoogleSignInIncompleteError(new ApiError(401, {}), false)),
    ).toBe(plain);
  });

  it("nunca muestra el texto del backend: un 409 desconocido o un 500 usan el genérico", () => {
    const generic = googleSignInErrorMessage(new Error("red"));
    expect(googleSignInErrorMessage(conflict("otro_codigo"))).toBe(generic);
    expect(googleSignInErrorMessage(new ApiError(500, { detail: "traza" }))).toBe(generic);
  });
});
