import type { LoginResult } from "@ynara/core/features/auth";
import { describe, expect, it, vi } from "vitest";

// Entorno `node` sin RN: los stores (SecureStore, AsyncStorage) se reemplazan por
// fakes mínimos. Acá solo se verifica que el login dispare la sincronización del
// huso; `syncTimeZone` tiene sus propios tests en core.
const { syncTimeZone } = vi.hoisted(() => ({ syncTimeZone: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@ynara/core/features/profile", () => ({
  syncTimeZone,
  deriveProfileHydration: () => ({ user: {}, a11y: {} }),
}));
vi.mock("@/stores/user", () => {
  const state = { setAuth: vi.fn() };
  return { useUserStore: { getState: () => state, setState: vi.fn() } };
});
vi.mock("@/stores/a11y", () => ({ useA11yStore: { getState: () => ({}) } }));

const { recoverProfileFromLogin } = await import("./recoverProfileFromLogin");

describe("recoverProfileFromLogin", () => {
  it("dispara la sincronización del huso con el me y el token del login", () => {
    const session = {
      userId: "u1",
      token: "t1",
      user: { time_zone: "UTC" },
    } as unknown as LoginResult;

    recoverProfileFromLogin(session);

    expect(syncTimeZone).toHaveBeenCalledTimes(1);
    expect(syncTimeZone).toHaveBeenCalledWith(session.user, "t1");
  });
});
