import { defineConfig, devices } from "@playwright/test";

/**
 * E2E del diseño nuevo (`FEATURES.newDesign`, plan del 12/12). Mismo criterio que
 * `playwright.config.ts`, pero el servidor arranca con el interruptor prendido
 * (`NEXT_PUBLIC_NEW_DESIGN=true`, se lee al compilar) y en otro puerto. Corre
 * aparte para no compartir el `.next` con el servidor de la app de siempre:
 *
 *   pnpm exec playwright test --config tests/e2e/playwright.diseno-nuevo.config.ts
 *
 * Reescribe con la misma intención los specs que el marco nuevo cambia (tema por
 * defecto, a11y con axe, foco, menos movimiento, scroll del `<main>`, `/buscar`).
 */
export default defineConfig({
  testDir: "./diseno-nuevo",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://localhost:3101",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command:
      "pnpm --filter @ynara/web exec msw init public/ --no-save && pnpm --filter @ynara/web exec next dev --port 3101",
    url: "http://localhost:3101",
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
    env: {
      NEXT_PUBLIC_ENABLE_MOCKS: "true",
      NEXT_PUBLIC_API_URL: "http://localhost:8080",
      NEXT_PUBLIC_NEW_DESIGN: "true",
    },
  },
});
