import { expect, type Page, test } from "@playwright/test";
import { seedOnboarded } from "./seed";

/**
 * Lo del kit que solo se ve con la cascada de verdad (vitest corre sin CSS): el
 * gradiente de la superficie de marca sigue a un `--tint` en línea y el anillo de
 * foco es blanco también adentro del relleno de marca. Las piezas se inyectan en
 * `/hoy` (con el marco y `kit.css` cargados) y se miden con `getComputedStyle`.
 */

/** Un color CSS como lo serializa el navegador (`rgb(r, g, b)`). */
function computedColor(page: Page, color: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement("i");
    probe.style.color = value;
    document.body.append(probe);
    const out = getComputedStyle(probe).color;
    probe.remove();
    return out;
  }, color);
}

test.describe("kit — superficie y relleno de marca", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    await expect(page.locator("main#contenido")).toBeVisible();
  });

  test("un --tint en línea cambia el gradiente de la superficie (no el del modo activo)", async ({
    page,
  }) => {
    const vida = await computedColor(page, "var(--tint-vida)");
    const active = await computedColor(page, "var(--tint)");
    expect(vida).not.toBe(active);
    const image = await page.evaluate(() => {
      const surface = document.createElement("div");
      surface.className = "y-brand-surface";
      surface.style.setProperty("--tint", "var(--tint-vida)");
      document.body.append(surface);
      const out = getComputedStyle(surface).backgroundImage;
      surface.remove();
      return out;
    });
    expect(image).toContain("linear-gradient");
    expect(image).toContain(vida);
    expect(image).not.toContain(active);
  });

  test("un --tint en línea también cambia el relleno de marca", async ({ page }) => {
    const vida = await computedColor(page, "var(--tint-vida)");
    const active = await computedColor(page, "var(--tint)");
    const image = await page.evaluate(() => {
      const fill = document.createElement("div");
      fill.className = "y-brand-fill";
      fill.style.setProperty("--tint", "var(--tint-vida)");
      document.body.append(fill);
      const out = getComputedStyle(fill).backgroundImage;
      fill.remove();
      return out;
    });
    expect(image).toContain(vida);
    expect(image).not.toContain(active);
  });

  test("adentro de .y-brand-fill el anillo de foco es blanco", async ({ page }) => {
    const white = await computedColor(page, "#ffffff");
    const shadow = await page.evaluate(() => {
      const fill = document.createElement("div");
      fill.className = "y-brand-fill";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Probar";
      fill.append(button);
      document.body.append(fill);
      // Sin un clic previo, el foco por código cuenta como `:focus-visible`.
      button.focus();
      const out = getComputedStyle(button).boxShadow;
      fill.remove();
      return out;
    });
    expect(shadow).toMatch(/0px 0px 0px 4px/);
    expect(shadow).toContain(white);
  });

  test("adentro de .y-panel-noche, en Marfil, el anillo usa el azul aclarado de Noche", async ({
    page,
  }) => {
    const ring = await computedColor(page, "#a9b9e6");
    const flat = await computedColor(page, "var(--color-accent-text)");
    expect(ring).not.toBe(flat);
    const shadow = await page.evaluate(() => {
      const panel = document.createElement("div");
      panel.className = "y-panel-noche";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Probar";
      panel.append(button);
      document.body.append(panel);
      button.focus();
      const out = getComputedStyle(button).boxShadow;
      panel.remove();
      return out;
    });
    expect(shadow).toMatch(/0px 0px 0px 4px/);
    expect(shadow).toContain(ring);
    expect(shadow).not.toContain(flat);
  });
});
