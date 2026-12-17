import { expect, type Page, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";
import { seedOnboarded, seedTheme, WIDTHS } from "./seed";

/**
 * Chat y Voz del diseño nuevo (PR 5), con el interruptor prendido y los mocks
 * MSW: el inicio con sugerencias por modo (y el vacío de una cuenta nueva), un
 * turno que dice «Tenía a mano N recuerdos» y los despliega, borrar una charla
 * con deshacer, axe en los dos temas y la voz que se abre y se cierra.
 */

/** «Tenía a mano un recuerdo» o «Tenía a mano N recuerdos». */
const WHY = /^Tenía a mano (un recuerdo|\d+ recuerdos)$/;

async function startFromSuggestion(page: Page) {
  await page.goto("/chat");
  await page
    .getByRole("list", { name: "Sugerencias para arrancar" })
    .getByRole("button")
    .first()
    .click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
  // La respuesta del mock cierra con los recuerdos que tuvo a mano (solo referencias).
  await expect(page.getByRole("button", { name: WHY })).toBeVisible();
}

test.describe("chat nuevo", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
  });

  test("cuenta nueva: Ynara saluda primero, con sugerencias y sin «Seguir una conversación»", async ({
    page,
  }) => {
    // Sin charlas en la cuenta (`lib/mockAccount.ts`): el mock de `/v1/sessions` da 0.
    await page.addInitScript(() => localStorage.setItem("ynara.mock.cuenta", "nueva"));
    await page.goto("/chat");
    await expect(page.getByRole("heading", { level: 1, name: "Hola, Mateo." })).toBeVisible();
    await expect(page.getByText("¿De qué hablamos?")).toHaveCount(0);
    const prompts = page
      .getByRole("list", { name: "Sugerencias para arrancar" })
      .getByRole("button");
    await expect(prompts.first()).toBeVisible();
    await expect(page.getByText("Seguir una conversación")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Escribí tu mensaje" })).toBeVisible();
    // Después de la primera charla, el saludo no vuelve. Una cuenta nueva no tiene
    // recuerdos, así que la respuesta no cierra con «Tenía a mano…»: alcanza con
    // que Ynara conteste.
    await prompts.first().click();
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    await expect(page.getByRole("button", { name: "Copiar la pregunta" })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Conversación" }).getByText(/^Dale, me ocupo de/),
    ).toBeVisible();
    await page.goto("/chat");
    await expect(page.getByRole("heading", { level: 1, name: "¿De qué hablamos?" })).toBeVisible();
  });

  test("una cuenta que ya charló en otro dispositivo no recibe el saludo", async ({ page }) => {
    await page.goto("/chat");
    await expect(page.getByRole("heading", { level: 1, name: "¿De qué hablamos?" })).toBeVisible();
  });

  test("una sugerencia abre la charla; «Tenía a mano N recuerdos» se despliega", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await startFromSuggestion(page);
    const why = page.getByRole("button", { name: WHY });
    await expect(why).toHaveAttribute("aria-expanded", "false");
    await why.click();
    await expect(why).toHaveAttribute("aria-expanded", "true");
    // Cada recuerdo se pide al desplegar y lleva a su hoja en Memoria.
    const rows = page.locator(".y-chat-why-list a");
    await expect(rows.first()).toBeVisible();
    await expect(rows.first()).toHaveAttribute("href", /\/memoria\?recuerdo=.+&capa=/);
    // La charla ya tiene título en la cabecera.
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("¿De qué hablamos?");
  });

  test("escribir en el compositor manda y Ynara responde", async ({ page }) => {
    await page.goto("/chat");
    const field = page.getByRole("textbox", { name: "Escribí tu mensaje" });
    await field.fill("Hola, ¿cómo va?");
    await field.press("Enter");
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    await expect(page.getByText("Hola, ¿cómo va?").first()).toBeVisible();
    await expect(page.getByRole("button", { name: WHY })).toBeVisible();
  });

  test("borrar una charla del historial se puede deshacer", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await startFromSuggestion(page);
    await page.getByRole("button", { name: "Conversaciones" }).click();
    const sheet = page.getByRole("dialog", { name: "Conversaciones" });
    await sheet.getByRole("button", { name: /^Borrar «/ }).click();
    // Era la abierta: se vuelve al inicio del chat, que ya no la ofrece.
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByText("Seguir una conversación")).toHaveCount(0);
    await page.getByRole("button", { name: "Deshacer" }).click();
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    await expect(page.getByRole("button", { name: WHY })).toBeVisible();
  });

  test("el hilo no scrollea en horizontal a 375 px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await startFromSuggestion(page);
    const overflow = await page.evaluate(() => {
      const thread = document.querySelector<HTMLElement>("[data-thread]");
      return thread ? thread.scrollWidth - thread.clientWidth : -1;
    });
    expect(overflow).toBe(0);
  });

  // El resto de las pantallas crecen con su contenido y scrollea el `<main>`. El chat
  // no: se queda del alto del panel, con el compositor siempre a la vista.
  test("el hilo scrollea adentro: el <main> no crece con la charla", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 560 });
    await startFromSuggestion(page);
    const sobra = await page.evaluate(() => {
      const thread = document.querySelector<HTMLElement>("[data-thread]");
      const main = document.querySelector<HTMLElement>("main#contenido");
      return {
        hilo: thread ? thread.scrollHeight - thread.clientHeight : -1,
        main: main ? main.scrollHeight - main.clientHeight : -1,
      };
    });
    expect(sobra.hilo).toBeGreaterThan(0);
    expect(sobra.main).toBe(0);
  });
});

test.describe("chat nuevo — a11y con axe", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
  });

  for (const width of WIDTHS) {
    for (const theme of ["light", "dark"] as const) {
      test(`/chat y una charla a ${width} px en ${theme === "light" ? "Marfil" : "Noche"}`, async ({
        page,
      }) => {
        await seedTheme(page, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/chat");
        await expect(page.getByRole("heading", { name: "¿De qué hablamos?" })).toBeVisible();
        let violations = await gatedViolations(page);
        expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
        await startFromSuggestion(page);
        await page.getByRole("button", { name: WHY }).click();
        await expect(page.locator(".y-chat-why-list a").first()).toBeVisible();
        violations = await gatedViolations(page);
        expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
      });
    }
  }
});

test.describe("voz nueva", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
  });

  test("la muesca abre la voz en superficie de marca y «Cerrar la voz» vuelve", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    await page.locator(".y-notch-btn").click();
    const voice = page.getByRole("dialog", { name: "Hablar con Ynara" });
    await expect(voice).toBeVisible();
    await expect(voice.locator(".y-voz-state")).not.toBeEmpty();
    await expect(voice.getByRole("button", { name: "Escribir en el chat" })).toBeVisible();
    await voice.getByRole("button", { name: "Cerrar la voz" }).click();
    await expect(voice).toBeHidden();
    // Sin hablar, la charla que abrió la voz no queda en el historial.
    await page.goto("/chat");
    await expect(page.getByText("Seguir una conversación")).toHaveCount(0);
  });

  test("en el celular, el diamante de la barra abre la voz", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/hoy");
    await page.locator(".y-ask").click();
    const voice = page.getByRole("dialog", { name: "Hablar con Ynara" });
    await expect(voice).toBeVisible();
    const violations = await gatedViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
    // El foco con el teclado, en blanco sobre la marca (el azul de la casa no se vería).
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(() =>
      document.activeElement ? getComputedStyle(document.activeElement).boxShadow : "",
    );
    expect(ring).toContain("rgb(255, 255, 255)");
    await page.keyboard.press("Escape");
    await expect(voice).toBeHidden();
  });
});
