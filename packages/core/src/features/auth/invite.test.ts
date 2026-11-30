import { describe, expect, it } from "vitest";
import { ApiError } from "../../api";
import {
  INVITE_ERROR_CODES,
  INVITE_ERROR_COPY,
  inviteErrorCode,
  inviteErrorMessage,
} from "./invite";

const forbidden = (code: unknown) =>
  new ApiError(403, { detail: { code, message: "respaldo del backend" } });

describe("inviteErrorCode", () => {
  it.each(INVITE_ERROR_CODES)("reconoce el 403 %s", (code) => {
    expect(inviteErrorCode(forbidden(code))).toBe(code);
    expect(inviteErrorMessage(forbidden(code))).toBe(INVITE_ERROR_COPY[code]);
  });

  it("ignora otros errores y otros shapes", () => {
    expect(inviteErrorCode(new ApiError(409, { detail: "email ya registrado" }))).toBeNull();
    expect(inviteErrorCode(new ApiError(403, { detail: "prohibido" }))).toBeNull();
    expect(inviteErrorCode(forbidden("otra_cosa"))).toBeNull();
    expect(inviteErrorCode(new ApiError(403, null))).toBeNull();
    expect(inviteErrorCode(new Error("network"))).toBeNull();
    expect(inviteErrorMessage(new Error("network"))).toBeNull();
  });
});
