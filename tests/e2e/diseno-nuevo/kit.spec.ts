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

/**
 * La franja de una carta de atrás de la pila: una línea con el título y, si entran
 * los dos enteros, la meta. La pieza se inyecta con el ancho de la columna derecha
 * (300 px menos el margen) y se mide qué quedó a la vista. Con `open`, el foco entra
 * a la pila y la franja crece, igual que con el mouse encima.
 */
function tabState(page: Page, title: string, meta: string, open = false) {
  return page.evaluate(
    ([titleText, metaText, withFocus]) => {
      const stack = document.createElement("div");
      stack.className = "y-stack";
      stack.style.width = "296px";
      const card = document.createElement("div");
      card.className = "y-scard";
      const tab = document.createElement("span");
      tab.className = "y-scard-tab";
      const titleEl = document.createElement("b");
      titleEl.textContent = titleText;
      const metaEl = document.createElement("span");
      metaEl.textContent = metaText;
      tab.append(titleEl, metaEl);
      card.append(tab);
      stack.append(card);
      document.body.append(stack);
      if (withFocus) {
        card.tabIndex = 0;
        card.focus();
      }
      const strip = tab.getBoundingClientRect();
      const metaBox = metaEl.getBoundingClientRect();
      const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;
      const out = {
        titleCut: cut(titleEl),
        metaShown: metaBox.width > 1 && metaBox.top < strip.bottom - 1,
        metaCut: cut(metaEl),
        stripHeight: Math.round(strip.height),
      };
      stack.remove();
      return out;
    },
    [title, meta, open] as const,
  );
}

test.describe("kit — la franja de las cartas de atrás de la pila", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    await expect(page.locator("main#contenido")).toBeVisible();
  });

  test("si el título y la meta entran, se ven los dos enteros", async ({ page }) => {
    const state = await tabState(page, "Foco", "Costumbre · hace 3 días");
    expect(state).toMatchObject({ titleCut: false, metaShown: true, metaCut: false });
  });

  test("si no entran los dos, queda el título entero y la meta no aparece", async ({ page }) => {
    const state = await tabState(
      page,
      "Reunión con cátedra",
      "El miércoles 16 de diciembre a las 16 hs",
    );
    expect(state.titleCut).toBe(false);
    expect(state.metaShown).toBe(false);
  });

  test("un título largo se corta solo: nunca hay dos textos cortados a la vez", async ({
    page,
  }) => {
    const state = await tabState(
      page,
      "Charlaron sobre cómo encarar el brief de Õmi. Quedaste en mover la entrega una semana.",
      "Momento · ayer",
    );
    expect(state.titleCut).toBe(true);
    expect(state.metaShown).toBe(false);
  });

  test("con la pila abierta vale lo mismo: la meta que no entra no asoma", async ({ page }) => {
    const closed = await tabState(page, "Reunión con cátedra", "El miércoles 16 de diciembre");
    const open = await tabState(page, "Reunión con cátedra", "El miércoles 16 de diciembre", true);
    expect(open.stripHeight).toBeGreaterThan(closed.stripHeight);
    expect(open.titleCut).toBe(false);
    expect(open.metaShown).toBe(false);
  });
});

test.describe("kit — la sugerencia con subtítulo del rincón", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/hoy");
    await expect(page.locator("main#contenido")).toBeVisible();
  });

  // Con varios renglones la píldora se vuelve una esquina de medio alto del chip y el
  // primer renglón queda adentro de la curva. Se mide la esquina de arriba a la izquierda.
  test("el texto no se mete en la esquina redondeada", async ({ page }) => {
    const pinched = await page.evaluate(() => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "y-cchip has-sub";
      chip.style.width = "264px";
      const label = document.createElement("span");
      label.className = "y-cchip-label";
      label.textContent = "Bloquear de 14:30 a 15:30: Bloque de foco 10:30–12:00";
      const sub = document.createElement("span");
      sub.className = "y-cchip-sub";
      sub.textContent = "Por qué: 90 min sin notificaciones para la propuesta Õmi";
      chip.append(label, sub);
      document.body.append(chip);
      const box = chip.getBoundingClientRect();
      const text = label.getBoundingClientRect();
      const radius = Math.min(
        Number.parseFloat(getComputedStyle(chip).borderTopLeftRadius),
        box.width / 2,
        box.height / 2,
      );
      const x = text.left - box.left;
      const y = text.top - box.top;
      chip.remove();
      return x < radius && y < radius && (radius - x) ** 2 + (radius - y) ** 2 > radius ** 2;
    });
    expect(pinched).toBe(false);
  });
});
