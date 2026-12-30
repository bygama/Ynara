import { expect, type Page, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";
import { seedOnboarded, seedPushNudgeClosed, seedTheme, WIDTHS } from "./seed";

/**
 * Hoy y Agenda con el diseño nuevo (PR 4 del plan del 12/12), contra los mocks MSW.
 * Los mocks se fechan con el reloj del navegador (la semana de hoy, ahora + 2 h): se
 * fija la hora a un miércoles a las 10 para que lo que se ve no dependa del día en
 * que corre. Solo la fecha: los timers siguen andando.
 *
 * Con esa hora, los mocks dan: «Reunión con cátedra» hoy a las 16, el recordatorio
 * «Llamar a Sofi por el cumple» a las 12 y «Bloque de tesis» mañana a las 9.
 */
const MIERCOLES_10 = new Date(2026, 11, 16, 10, 0);
const LLAMADA = "0193c001-0000-4000-8000-000000000002";
const SISTEMAS = "0193d001-0000-4000-8000-000000000001";

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(MIERCOLES_10);
  await page.goto(path);
  await expect(page.locator("main#contenido")).toBeVisible();
}

test.describe("Hoy — diseño nuevo", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1024, height: 900 });
  });

  test("lo próximo, el hilo con el recordatorio y los pendientes", async ({ page }) => {
    await open(page, "/hoy");
    const next = page.getByRole("button", { name: /Lo próximo/ });
    await expect(next).toContainText("Reunión con cátedra");
    await expect(next).toContainText("En 6 h");
    const hilo = page.getByRole("list", { name: "Tu día" });
    await expect(hilo.getByText("Ahora", { exact: true })).toBeVisible();
    const rem = hilo.getByRole("button", { name: "Hecho: Llamar a Sofi por el cumple, 12:00" });
    await rem.click();
    await expect(rem).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".y-toast")).toContainText("Listo, recordatorio hecho.");
    await expect(
      page.getByRole("checkbox", { name: /^Llamada con equipo de diseño/ }),
    ).toBeVisible();
  });

  for (const width of [375, 1440]) {
    test(`el texto de un recordatorio abre su hoja: posponer y borrar, a ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 });
      await open(page, "/hoy");
      const row = page.getByRole("button", { name: /^Llamar a Sofi por el cumple/ });
      // El círculo y el texto se tocan por separado y no dejan un hueco entre los dos.
      const tick = page.getByRole("button", { name: /^Hecho: Llamar a Sofi/ });
      const [a, b] = [await tick.boundingBox(), await row.boundingBox()];
      expect(Math.abs((a?.x ?? 0) + (a?.width ?? 0) - (b?.x ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.min(a?.height ?? 0, b?.height ?? 0)).toBeGreaterThanOrEqual(44);

      await row.click();
      const sheet = page.getByRole("dialog", { name: "Llamar a Sofi por el cumple" });
      await expect(sheet).toContainText("Hoy, 12:00");
      expect(await gatedViolations(page)).toEqual([]);
      await sheet.getByRole("button", { name: /1 hora más tarde/ }).click();
      await expect(sheet).toBeHidden();
      await expect(page.locator(".y-toast")).toContainText("Lo pasé para las 13:00.");
      await expect(
        page.getByRole("button", { name: /^Hecho: Llamar a Sofi.+13:00/ }),
      ).toBeVisible();

      await row.click();
      await sheet.getByRole("button", { name: "Borrar" }).click();
      await expect(row).toHaveCount(0);
      await page.locator(".y-toast").getByRole("button", { name: "Deshacer" }).last().click();
      await expect(row).toBeVisible();
    });
  }

  // La letra chica de la escala es `--fs-small` (14 px): por debajo solo van las
  // pestañas de la barra. Un `<small>` sin regla propia cae al 80 % del navegador.
  test("la hora de lo próximo va en la letra chica de la escala", async ({ page }) => {
    await open(page, "/hoy");
    const next = page.getByRole("button", { name: /Lo próximo/ });
    await expect(next).toContainText("Reunión con cátedra");
    await expect(next.locator("small")).toHaveCSS("font-size", "14px");
  });

  // En el celular, «Ahora no» va en el renglón de «Bloquear de…» (antes bajaba un
  // renglón entero y quedaba suelto entre la sugerencia y lo que sigue en el hilo).
  test("a 375 px, «Ahora no» queda en el renglón de la acción de la sugerencia", async ({
    page,
  }) => {
    await seedPushNudgeClosed(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, "/hoy");
    const later = page.getByRole("button", { name: "Ahora no" });
    await expect(later).toBeVisible();
    const action = page.locator(".y-hoy-acts > :first-child");
    await expect(action).toHaveText(/^(Bloquear de .+|Hablarlo con Ynara)$/);
    const a = await action.boundingBox();
    const b = await later.boundingBox();
    expect(Math.abs((a?.y ?? 0) - (b?.y ?? 100))).toBeLessThanOrEqual(1);
  });

  // El botón de cerrar mide 40 px (44 en táctil) y el título 24: sin centrarlo, el
  // título queda arriba y la cruz unos 9 px más abajo, en todas las hojas sin portada
  // (en lectura, la del evento la lleva: ahí la cruz va con el cuándo, no con el título).
  test("en la hoja, el título y «Cerrar» quedan a la misma altura", async ({ page }) => {
    for (const width of [375, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, "/hoy");
      await page.getByRole("button", { name: /Lo próximo/ }).click();
      await page
        .getByRole("dialog", { name: "Reunión con cátedra" })
        .getByRole("button", { name: "Editar" })
        .click();
      const sheet = page.getByRole("dialog", { name: "Editar evento" });
      await expect(sheet).toBeVisible();
      const delta = await sheet.evaluate((el) => {
        const title = el.querySelector("h2");
        const close = el.querySelector('button[aria-label="Cerrar"]');
        if (!title || !close) return Number.NaN;
        const range = document.createRange();
        range.selectNodeContents(title);
        const text = range.getBoundingClientRect();
        const button = close.getBoundingClientRect();
        return Math.abs(text.top + text.height / 2 - (button.top + button.height / 2));
      });
      expect(delta).toBeLessThanOrEqual(2);
    }
  });

  test("sumar un pendiente y abrir su hoja por enlace", async ({ page }) => {
    await open(page, "/hoy");
    const add = page.getByRole("textbox", { name: "Sumar un pendiente" });
    await add.fill("Pagar la luz");
    await add.press("Enter");
    await expect(page.getByRole("checkbox", { name: "Pagar la luz", exact: true })).toBeVisible();

    await page.goto(`/hoy?pendiente=${LLAMADA}`);
    const sheet = page.getByRole("dialog", { name: "Pendiente" });
    await expect(sheet.getByRole("textbox", { name: "Qué" })).toHaveValue(
      "Llamada con equipo de diseño",
    );
    await sheet.getByRole("button", { name: "Cancelar" }).click();
    await expect(page).toHaveURL(/\/hoy$/);
  });
});

test.describe("Agenda — diseño nuevo", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1024, height: 900 });
  });

  test("entra en Día; el selector suma Semana y Mes, sin Lista", async ({ page }) => {
    await open(page, "/agenda");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Miércoles 16");
    await expect(
      page.getByRole("group", { name: /Semana del 16 al 22 de diciembre/ }),
    ).toBeVisible();
    await expect(page.getByRole("list", { name: "Lo de hoy" })).toContainText(
      "Reunión con cátedra",
    );
    await expect(page.getByRole("radio", { name: "Día" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Semana" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Mes" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Lista" })).toHaveCount(0);
  });

  test("alta en lenguaje natural con vista previa, y lleva al día", async ({ page }) => {
    await open(page, "/agenda");
    const quick = page.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" });
    await quick.fill("dentista mañana 19 hs");
    await quick.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Revisá antes de agendar" });
    await expect(sheet).toContainText("Dentista · mañana 19 hs · 1 h");
    await sheet.getByRole("button", { name: "Agendar" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Jueves 17");
    await expect(page.getByRole("list", { name: "Lo de mañana" })).toContainText("Dentista");
  });

  // En un celular el ejemplo del campo no entra entero: que termine en puntos
  // suspensivos y no en una palabra cortada al medio («…mañana 1»).
  test("el ejemplo del campo, si no entra, termina en puntos suspensivos", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page, "/agenda");
    const quick = page.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" });
    await expect(quick).toBeVisible();
    await expect(quick).toHaveCSS("text-overflow", "ellipsis");
  });

  test("/agenda?evento=<id> abre la hoja en lectura", async ({ page }) => {
    await open(page, `/agenda?evento=${SISTEMAS}`);
    const sheet = page.getByRole("dialog", { name: "Clase de Sistemas" });
    await expect(sheet).toContainText("Aula Magna");
    await sheet.getByRole("button", { name: "Cerrar" }).click();
    await expect(page).toHaveURL(/\/agenda$/);
  });
});

test.describe("Hoy y Agenda — a11y con axe", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
  });

  // Con la hora fija, «Lo próximo» (superficie de marca) y el hilo tienen datos: el
  // axe de `marco.spec.ts` corre con el reloj real y puede no verlos.
  for (const [path, hilo] of [
    ["/hoy", "Tu día"],
    ["/agenda", "Lo de hoy"],
  ] as const) {
    for (const width of WIDTHS) {
      for (const theme of ["light", "dark"] as const) {
        test(`${path} a ${width} px en ${theme === "light" ? "Marfil" : "Noche"} no tiene violations que gateen`, async ({
          page,
        }) => {
          await seedTheme(page, theme);
          await page.setViewportSize({ width, height: 900 });
          await open(page, path);
          await expect(page.getByRole("list", { name: hilo })).toContainText("Reunión con cátedra");
          const violations = await gatedViolations(page);
          expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
        });
      }
    }
  }

  test("la hoja del pendiente y la vista previa del evento pasan axe", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, `/hoy?pendiente=${LLAMADA}`);
    await expect(page.getByRole("dialog", { name: "Pendiente" })).toBeVisible();
    expect(await gatedViolations(page)).toEqual([]);
    await open(page, "/agenda");
    const quick = page.getByRole("textbox", { name: "Sumar un evento: qué y cuándo" });
    await quick.fill("cena el viernes 21 hs");
    await quick.press("Enter");
    await expect(page.getByRole("dialog", { name: "Revisá antes de agendar" })).toBeVisible();
    expect(await gatedViolations(page)).toEqual([]);
  });
});
