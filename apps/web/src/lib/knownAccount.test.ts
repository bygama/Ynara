import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetKnownAccount, hasKnownAccount, markKnownAccount } from "./knownAccount";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("knownAccount", () => {
  it("un navegador nuevo no tiene una cuenta conocida", () => {
    expect(hasKnownAccount()).toBe(false);
  });

  it("después de marcarlo la tiene, y al olvidarla deja de tenerla", () => {
    markKnownAccount();
    expect(hasKnownAccount()).toBe(true);

    forgetKnownAccount();
    expect(hasKnownAccount()).toBe(false);
  });

  it("guarda solo una marca: ni el mail ni el id de la cuenta", () => {
    markKnownAccount();
    expect(window.localStorage.getItem("ynara.known-account")).toBe("1");
    expect(window.localStorage.length).toBe(1);
  });

  it("si el navegador bloquea el almacenamiento, no rompe y contesta que no", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });

    expect(() => markKnownAccount()).not.toThrow();
    expect(() => forgetKnownAccount()).not.toThrow();
    expect(hasKnownAccount()).toBe(false);
  });
});
