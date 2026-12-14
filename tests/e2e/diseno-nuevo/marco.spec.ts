import { expect, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";
import { seedOnboarded, seedTheme, silenceDevOverlay, WIDTHS } from "./seed";

/**
 * El marco nuevo con el interruptor prendido. Reescribe con la misma intención
 * los specs de la app de siempre que el marco cambia: theme.spec (tema por
 * defecto y pre-paint), a11y.spec (axe en claro y en Noche), smooth-scroll.spec
 * (el `<main>` es el que scrollea) y la búsqueda (`/buscar` → la paleta).
 */

test.describe("marco nuevo — tema", () => {
  test("Marfil por defecto, sin preferencia guardada, desde el pre-paint", async ({ page }) => {
    await page.route("**/_next/**/*.js", (route) => route.abort());
    await page.goto("/test-ds", { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).not.toHaveClass(/theme-dark/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("html")).toHaveAttribute("data-ui", "v2");
  });

  test("Noche guardada gana sobre el default, sin flash", async ({ page }) => {
    await seedTheme(page, "dark");
    await page.route("**/_next/**/*.js", (route) => route.abort());
    await page.goto("/test-ds", { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveClass(/theme-dark/);
  });
});

test.describe("marco nuevo — a11y con axe", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
  });

  for (const width of WIDTHS) {
    for (const theme of ["light", "dark"] as const) {
      test(`/hoy a ${width} px en ${theme === "light" ? "Marfil" : "Noche"} no tiene violations que gateen`, async ({
        page,
      }) => {
        await seedTheme(page, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/hoy");
        await expect(page.locator("main#contenido")).toBeVisible();
        const violations = await gatedViolations(page);
        expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
      });
    }
  }
});

test.describe("marco nuevo — estructura y foco", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
  });

  test("un solo <main>, el skip-link primero y una sola navegación visible por ancho", async ({
    page,
  }) => {
    await silenceDevOverlay(page);
    for (const width of [375, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      // Carga limpia en cada ancho: el foco arranca desde el principio del documento.
      await page.goto("/hoy");
      await expect(page.getByRole("main")).toHaveCount(1);
      await expect(page.getByRole("navigation", { name: "Principal" })).toHaveCount(1);
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Saltar al contenido" })).toBeFocused();
    }
  });

  test("el foco de teclado se ve en el riel (anillo con el acento)", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    const agenda = page.getByRole("link", { name: "Agenda", exact: true });
    const shadow = () => agenda.evaluate((el) => getComputedStyle(el).boxShadow);
    const accent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--color-accent-text").trim(),
    );
    const before = await shadow();
    // Con el teclado: del ícono de Hoy al de Chat y al de Agenda.
    await page.getByRole("link", { name: "Hoy", exact: true }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(agenda).toBeFocused();
    const focused = await shadow();
    expect(focused).not.toBe(before);
    // El anillo de la casa: 2 px del fondo y 4 px del acento de texto.
    expect(focused).toMatch(/0px 0px 0px 4px/);
    const rgb = await page.evaluate((color) => {
      const probe = document.createElement("i");
      probe.style.color = color;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    }, accent);
    expect(focused).toContain(rgb);
  });

  test("la muesca sigue a la sección", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    const notch = page.locator(".y-notch-btn");
    const y1 = (await notch.boundingBox())?.y ?? 0;
    await page.getByRole("link", { name: "Agenda", exact: true }).click();
    await expect(page).toHaveURL(/\/agenda/);
    await expect.poll(async () => (await notch.boundingBox())?.y ?? 0).toBeGreaterThan(y1);
  });

  test("el <main> es el contenedor que scrollea", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 600 });
    await page.goto("/memoria");
    const main = page.locator("main#contenido");
    const overflow = await main.evaluate((el) => getComputedStyle(el).overflowY);
    expect(overflow).toBe("auto");
    const docScrolls = await page.evaluate(
      () =>
        document.scrollingElement && document.scrollingElement.scrollHeight > window.innerHeight,
    );
    expect(docScrolls).toBe(false);
  });

  // El `<main>` reserva aire al final para que nada quede debajo de la barra, del
  // campo o del rincón. Ese aire tiene que venir después de lo último del contenido.
  test("al final del scroll, lo último del contenido queda entero arriba del velo", async ({
    page,
  }) => {
    for (const [width, height] of [
      [375, 812],
      [1366, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto("/tu");
      const cierre = page.getByText(/^Ynara es una inteligencia artificial/);
      await expect(cierre).toBeVisible();
      await page.locator("main#contenido").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const velo = page.locator(".y-panel-floor");
      await expect
        .poll(async () => {
          const texto = await cierre.boundingBox();
          const piso = await velo.boundingBox();
          return texto && piso ? Math.round(texto.y + texto.height - piso.y) : Number.NaN;
        })
        .toBeLessThanOrEqual(0);
    }
  });
});

test.describe("marco nuevo — menos movimiento", () => {
  test("con reduce la muesca y el marcador saltan (sin transición) y el diamante queda quieto", async ({
    page,
  }) => {
    await seedOnboarded(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    const transition = await page
      .locator(".y-rail-ind")
      .evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(transition).not.toContain("transform");
    const animation = await page
      .locator(".y-notch-btn .y-diamond-core")
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(animation).toBe("none");
  });
});

test.describe("marco nuevo — paleta en lugar de /buscar", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("Ctrl+K abre la paleta y Escape la cierra", async ({ page }) => {
    await page.goto("/hoy");
    await expect(page.locator("main#contenido")).toBeVisible();
    await page.keyboard.press("Control+k");
    const combobox = page.getByRole("combobox", { name: /Buscar/ });
    await expect(combobox).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(combobox).toBeHidden();
  });

  test("/buscar?q= abre la paleta con la búsqueda y deja la ruta en Hoy", async ({ page }) => {
    await page.goto("/buscar?q=dentista");
    await expect(page).toHaveURL(/\/hoy$/);
    await expect(page.getByRole("combobox", { name: /Buscar/ })).toHaveValue("dentista");
  });
});
