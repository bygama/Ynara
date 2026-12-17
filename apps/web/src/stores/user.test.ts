import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "./user";

const KEY = "ynara.user";

function persisted(token: string) {
  return JSON.stringify({ state: { userId: "user-1", token }, version: 0 });
}

describe("useUserStore (web)", () => {
  beforeEach(() => {
    useUserStore.getState().reset();
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    useUserStore.getState().reset();
    sessionStorage.clear();
    localStorage.clear();
  });

  it("persiste la sesión en localStorage, así sobrevive a cerrar la app instalada", () => {
    useUserStore.getState().setAuth({ userId: "user-1", token: "tok-test-123" });

    expect(localStorage.getItem(KEY)).toContain("tok-test-123");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("se pone al día cuando otra pestaña renueva o cierra la sesión", async () => {
    useUserStore.getState().setAuth({ userId: "user-1", token: "tok-a", refreshToken: "rt-1" });

    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: { userId: "user-1", token: "tok-b", refreshToken: "rt-2" },
        version: 0,
      }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    await vi.waitFor(() => expect(useUserStore.getState().refreshToken).toBe("rt-2"));
    expect(useUserStore.getState().token).toBe("tok-b");

    localStorage.setItem(KEY, JSON.stringify({ state: { userId: null, token: null }, version: 0 }));
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    await vi.waitFor(() => expect(useUserStore.getState().token).toBeNull());
  });

  it("muda una sesión vieja de sessionStorage a localStorage al cargar", async () => {
    sessionStorage.setItem(KEY, persisted("tok-viejo"));
    vi.resetModules();

    const { useUserStore: fresh } = await import("./user");

    expect(fresh.getState().token).toBe("tok-viejo");
    expect(localStorage.getItem(KEY)).toContain("tok-viejo");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("si localStorage ya tiene una sesión, gana esa y la vieja se descarta", async () => {
    localStorage.setItem(KEY, persisted("tok-nuevo"));
    sessionStorage.setItem(KEY, persisted("tok-viejo"));
    vi.resetModules();

    const { useUserStore: fresh } = await import("./user");

    expect(fresh.getState().token).toBe("tok-nuevo");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});
