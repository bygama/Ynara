import { expect, test } from "@playwright/test";

/**
 * E2E del tema Noche (DESIGN.md §3.1 / §16 #4).
 *
 * Cubre las tres patas del sistema de tema:
 *   (a) pre-paint: Noche es el default server-rendered (`<html>` ya trae
 *       `.theme-dark`), así que lo que el <script> inline del <head> tiene
 *       que hacer es SACARLA cuando `ynara.theme` persiste claro. Se
 *       verifica con los chunks de Next ABORTADOS, así React nunca hidrata
 *       y el cambio solo puede venir del pre-paint (anti-FOUC, la landmine
 *       alta del plan; sin el abort, el ThemeApplier post-hidratación daría
 *       falso verde);
 *   (b) toggle: el switch de /test-ds alterna la clase y el data-theme;
 *   (c) persistencia: la elección sobrevive al reload vía localStorage.
 *
 * Corre contra el dev de apps/web con MSW activo (ver playwright.config.ts).
 */

/** Formato de zustand/persist para la key ynara.theme. */
const LIGHT_PERSISTED = JSON.stringify({ state: { theme: "light" }, version: 0 });

/** `--color-bg-canvas` de cada tema (globals.css: `:root` y `html.theme-dark`). */
const CANVAS_LIGHT = "#eeeae2";
const CANVAS_DARK = "#242c3f";

/** Nombre accesible ESTABLE del switch (el estado lo porta aria-pressed). */
const TOGGLE_NAME = "Cambiar tema";

test.describe("tema Noche", () => {
  test("pre-paint: el script inline aplica el claro persistido sin React (sin FOUC)", async ({
    page,
  }) => {
    // Sembrar la preferencia ANTES de cargar el documento.
    await page.addInitScript((value) => {
      localStorage.setItem("ynara.theme", value);
    }, LIGHT_PERSISTED);

    // Abortar los chunks JS de Next ANTES de navegar: React nunca hidrata,
    // así que si la clase se va la sacó el <script> inline del <head>
    // (el pre-paint real), no el ThemeApplier post-hidratación.
    await page.route("**/_next/**/*.js", (route) => route.abort());

    await page.goto("/test-ds", { waitUntil: "domcontentloaded" });

    await expect(page.locator("html")).not.toHaveClass(/theme-dark/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // El token de claro ya rige el CSS computado antes de hidratar.
    const canvas = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--color-bg-canvas").trim(),
    );
    expect(canvas).toBe(CANVAS_LIGHT);
  });

  test("toggle: el switch de /test-ds alterna Noche ↔ claro y persiste", async ({ page }) => {
    await page.goto("/test-ds");

    // Default Noche (§3.1, dark-first): sin preferencia previa.
    await expect(page.locator("html")).toHaveClass(/theme-dark/);

    // El toggle vive dentro del contenido (espera a mocksReady + hidratación).
    const toggle = page.getByRole("button", { name: TOGGLE_NAME });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveText(/Tema: Noche/);
    await toggle.click();

    await expect(page.locator("html")).not.toHaveClass(/theme-dark/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toHaveText(/Tema: claro/);

    // Persistencia: tras reload el pre-paint restituye claro (el HTML del
    // server trae Noche, así que sin la preferencia volvería a oscuro).
    await page.reload({ waitUntil: "domcontentloaded" });
    const htmlClass = await page.evaluate(() => document.documentElement.className);
    expect(htmlClass).not.toContain("theme-dark");

    // Vuelta a Noche desde el switch.
    await page.getByRole("button", { name: TOGGLE_NAME }).click();
    await expect(page.locator("html")).toHaveClass(/theme-dark/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("las superficies cambian con el tema (token re-declarado)", async ({ page }) => {
    await page.goto("/test-ds");
    const canvasDark = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--color-bg-canvas").trim(),
    );
    expect(canvasDark).toBe(CANVAS_DARK);

    await page.getByRole("button", { name: TOGGLE_NAME }).click();
    await expect(page.locator("html")).not.toHaveClass(/theme-dark/);
    const canvasLight = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--color-bg-canvas").trim(),
    );
    expect(canvasLight).toBe(CANVAS_LIGHT);
  });
});
