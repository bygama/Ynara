import type { Page } from "@playwright/test";

/**
 * Siembras compartidas por los specs del diseño nuevo (módulo no-spec: Playwright
 * prohíbe importar un spec desde otro). Mismo formato que los specs de siempre.
 */
const ONBOARDED = JSON.stringify({
  state: {
    onboardingCompleted: true,
    displayName: "Mateo",
    userId: "e2e-user",
    token: "mock-token-login",
    refreshToken: null,
  },
  version: 0,
});

/** Onboarding completo y sesión, ANTES de cargar el documento. */
export async function seedOnboarded(page: Page): Promise<void> {
  await page.addInitScript((value) => {
    sessionStorage.setItem("ynara.user", value);
  }, ONBOARDED);
}

/** Tema guardado, ANTES de cargar el documento (pre-paint). */
export async function seedTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.addInitScript(
    (value) => {
      localStorage.setItem("ynara.theme", value);
    },
    JSON.stringify({ state: { theme }, version: 0 }),
  );
}

/** Los cuatro anchos que se revisan (plan, «Verificación y salida»). */
export const WIDTHS = [375, 1024, 1440, 1920] as const;
