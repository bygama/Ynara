import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/features");
});

async function defaultThemeWith(newDesign: boolean) {
  vi.doMock("@/lib/features", () => ({
    FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign },
  }));
  return (await import("./defaultTheme")).DEFAULT_THEME;
}

describe("DEFAULT_THEME", () => {
  it("con el interruptor apagado sigue en Noche (la app de siempre, intacta)", async () => {
    expect(await defaultThemeWith(false)).toBe("dark");
  });

  it("con el diseño nuevo es Marfil", async () => {
    expect(await defaultThemeWith(true)).toBe("light");
  });

  it("el store de tema arranca en el tema por defecto del interruptor", async () => {
    vi.doMock("@/lib/features", () => ({
      FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
    }));
    const { useThemeStore } = await import("@/stores/theme");
    useThemeStore.getState().reset();
    expect(useThemeStore.getState().theme).toBe("light");
    localStorage.clear();
  });
});
