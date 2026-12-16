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

/**
 * La propuesta de avisos ya contestada, ANTES de cargar el documento: sin esto, la
 * primera visita a Hoy la muestra en el «Ahora», en lugar de la sugerencia.
 */
export async function seedPushNudgeClosed(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("ynara.push.nudge", "closed");
  });
}

/** Los cuatro anchos que se revisan (plan, «Verificación y salida»). */
export const WIDTHS = [375, 1024, 1440, 1920] as const;

/**
 * El indicador de desarrollo de Next (`<nextjs-portal>`) solo existe en `next
 * dev` y, con los mocks prendidos, queda en el DOM antes que la app (la app se
 * monta en el cliente, después de los scripts): se llevaría el primer Tab. En
 * producción no está. Se lo deja inerte para medir el orden de foco de la app
 * tal cual, sin tocar la app ni lo que el test comprueba.
 */
export async function silenceDevOverlay(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const mute = () => {
      for (const el of document.querySelectorAll("nextjs-portal")) el.setAttribute("inert", "");
    };
    new MutationObserver(mute).observe(document, { childList: true, subtree: true });
    mute();
  });
}
