import { describe, expect, it } from "vitest";
import { base64UrlToBytes, sameBytes } from "./base64url";

/** Una clave pública VAPID real de ejemplo: el punto sin comprimir de 65 bytes. */
const VAPID =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

describe("base64UrlToBytes", () => {
  it("convierte una clave VAPID en sus 65 bytes, empezando por 0x04", () => {
    const bytes = base64UrlToBytes(VAPID);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(0x04);
  });

  it("lee los caracteres de base64url (- y _) como + y /", () => {
    expect([...base64UrlToBytes("-_8")]).toEqual([0xfb, 0xff]);
    expect([...base64UrlToBytes("+/8=")]).toEqual([0xfb, 0xff]);
  });

  it("acepta la entrada sin relleno y con relleno", () => {
    expect([...base64UrlToBytes("AQID")]).toEqual([1, 2, 3]);
    expect([...base64UrlToBytes("AQ")]).toEqual([1]);
    expect([...base64UrlToBytes("AQ==")]).toEqual([1]);
    expect([...base64UrlToBytes("")]).toEqual([]);
  });

  it("rechaza lo que no es base64", () => {
    expect(() => base64UrlToBytes("no es*clave")).toThrow(RangeError);
    expect(() => base64UrlToBytes("A")).toThrow(RangeError);
  });
});

describe("sameBytes", () => {
  it("compara un ArrayBuffer con un Uint8Array byte a byte", () => {
    const key = base64UrlToBytes(VAPID);
    const copy = key.slice().buffer;
    expect(sameBytes(copy, key)).toBe(true);
    const other = key.slice();
    other[64] = (other[64] ?? 0) ^ 1;
    expect(sameBytes(other, key)).toBe(false);
    expect(sameBytes(key.subarray(1), key)).toBe(false);
  });

  it("sin una de las dos, no son la misma", () => {
    expect(sameBytes(null, new Uint8Array([1]))).toBe(false);
    expect(sameBytes(new Uint8Array([1]), undefined)).toBe(false);
  });
});
