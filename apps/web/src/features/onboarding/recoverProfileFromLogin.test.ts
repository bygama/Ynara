import type { LoginResult } from "@ynara/core/features/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `applyA11yClasses` toca `document`/`matchMedia` (no fiable en jsdom): la
// mockeamos, pero dejamos el `useA11yStore` REAL para verificar que la
// hidratación escribe en el store. Partial mock vía importOriginal.
vi.mock("@/stores/a11y", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/a11y")>();
  return { ...actual, applyA11yClasses: vi.fn() };
});

// El huso se sincroniza con un PATCH aparte (`syncTimeZone` de core, con sus propios
// tests): acá solo se verifica que el login lo dispare con el `me` y el token.
const { syncTimeZone } = vi.hoisted(() => ({ syncTimeZone: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@ynara/core/features/profile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ynara/core/features/profile")>();
  return { ...actual, syncTimeZone };
});

import { useA11yStore } from "@/stores/a11y";
import { useUserStore } from "@/stores/user";
import { recoverProfileFromLogin } from "./recoverProfileFromLogin";

function makeSession(overrides: Partial<LoginResult["user"]> = {}): LoginResult {
  return {
    userId: "u1",
    token: "t1",
    user: {
      id: "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      email: "mateo@ynara.app",
      display_name: "Mateo",
      is_ephemeral: false,
      onboarding_completed: true,
      time_zone: "UTC",
      retention_sensitive_days: 365,
      preferences: {
        interested_modes: ["productividad", "estudio"],
        a11y: { text_size: "lg", high_contrast: true, motion: "reduce" },
      },
      created_at: "2025-01-01T00:00:00+00:00",
      updated_at: "2025-01-01T00:00:00+00:00",
      has_password: true,
      has_google: false,
      ...overrides,
    },
  };
}

beforeEach(() => {
  syncTimeZone.mockClear();
  useUserStore.getState().reset();
  useA11yStore.getState().reset();
});

describe("recoverProfileFromLogin", () => {
  it("dispositivo nuevo: hidrata user store + a11y desde el me y marca onboarding", () => {
    recoverProfileFromLogin(makeSession());

    const u = useUserStore.getState();
    expect(u.userId).toBe("u1");
    expect(u.token).toBe("t1");
    expect(u.displayName).toBe("Mateo");
    expect(u.interestedModes).toEqual(["productividad", "estudio"]);
    expect(u.onboardingCompleted).toBe(true);

    const a = useA11yStore.getState();
    expect(a.textSize).toBe("lg");
    expect(a.highContrast).toBe(true);
    expect(a.motion).toBe("reduce");
  });

  it("no pisa una a11y local ya customizada (no-clobber)", () => {
    useA11yStore.getState().setTextSize("sm");

    recoverProfileFromLogin(makeSession());

    // Lo local estaba customizado (≠ default) → la a11y del server NO se adopta.
    expect(useA11yStore.getState().textSize).toBe("sm");
  });

  it("no falsea onboardedAt (queda null, no la fecha del login)", () => {
    recoverProfileFromLogin(makeSession());
    expect(useUserStore.getState().onboardedAt).toBeNull();
  });

  it("dispara la sincronización del huso con el me y el token del login", () => {
    const session = makeSession({ time_zone: "UTC" });

    recoverProfileFromLogin(session);

    expect(syncTimeZone).toHaveBeenCalledTimes(1);
    expect(syncTimeZone).toHaveBeenCalledWith(session.user, "t1");
  });
});

describe("recoverProfileFromLogin — tema de la cuenta", () => {
  const withTheme = (theme: "light" | "dark" | "system") =>
    makeSession({
      preferences: {
        interested_modes: ["productividad"],
        theme,
      },
    });

  async function loadWith(newDesign: boolean) {
    vi.resetModules();
    vi.doMock("@/lib/features", () => ({
      FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign },
    }));
    const [{ recoverProfileFromLogin: recover }, { useThemeStore }, { DEFAULT_THEME }] =
      await Promise.all([
        import("./recoverProfileFromLogin"),
        import("@/stores/theme"),
        import("@/lib/defaultTheme"),
      ]);
    useThemeStore.setState({ theme: DEFAULT_THEME });
    return { recover, useThemeStore, DEFAULT_THEME };
  }

  afterEach(() => {
    vi.doUnmock("@/lib/features");
    vi.resetModules();
    document.documentElement.classList.remove("theme-dark");
  });

  it("diseño nuevo, dispositivo en el de fábrica: adopta el tema de la cuenta y lo aplica", async () => {
    const { recover, useThemeStore, DEFAULT_THEME } = await loadWith(true);
    expect(DEFAULT_THEME).toBe("light");
    recover(withTheme("dark"));
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(document.documentElement).toHaveClass("theme-dark");
  });

  it("diseño nuevo, tema elegido en este dispositivo: no lo pisa", async () => {
    const { recover, useThemeStore } = await loadWith(true);
    useThemeStore.setState({ theme: "system" });
    recover(withTheme("dark"));
    expect(useThemeStore.getState().theme).toBe("system");
  });

  it("diseño nuevo, cuenta sin tema guardado: el del dispositivo no se toca", async () => {
    const { recover, useThemeStore, DEFAULT_THEME } = await loadWith(true);
    recover(makeSession({ preferences: { interested_modes: ["productividad"] } }));
    expect(useThemeStore.getState().theme).toBe(DEFAULT_THEME);
    expect(document.documentElement).not.toHaveClass("theme-dark");
  });

  it("con el interruptor apagado no toca el tema (la app de siempre queda igual)", async () => {
    const { recover, useThemeStore, DEFAULT_THEME } = await loadWith(false);
    recover(withTheme("light"));
    expect(useThemeStore.getState().theme).toBe(DEFAULT_THEME);
  });
});
