import { expect, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";
import { seedOnboarded, seedTheme, WIDTHS } from "./seed";

/**
 * Bienvenida, Memoria y Vos con el diseño nuevo (PR 6 del plan del 12/12), contra
 * los mocks MSW. Reescribe con la misma intención lo que cubrían `onboarding.spec`
 * y `a11y.spec` para estas pantallas: el recorrido completo, axe en Marfil y en
 * Noche, y que la hoja del recuerdo reemplaza al detalle `/memoria/[id]`.
 */

/** Recuerdos de los mocks (`features/memory/mocks.ts`): el hecho de la tesis y una costumbre. */
const TESIS = "0193f001-0000-7000-8000-000000000001";
const FOCO_ID = "0193f003-0000-7000-8000-000000000001";
const FOCO_KEY = "foco_horario";

test.describe("bienvenida — el póster", () => {
  test("el recorrido entero sigue andando dentro del póster", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await expect(page.locator(".y-poster")).toBeVisible();
    await expect(page.getByText("Paso 1 de 6")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Creá tu cuenta" })).toBeVisible();
    await page.getByLabel("Email").fill("vos@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill("supersecreta1");
    await page.getByLabel("Repetir contraseña").fill("supersecreta1");
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    await expect(page.getByRole("heading", { name: "¿Cómo te llamo?" })).toBeVisible();
    await expect(page.getByText("Paso 2 de 6")).toBeVisible();
    await page.getByLabel("Tu nombre").fill("Mateo");
    await page.getByRole("button", { name: "Seguir" }).click();

    await expect(page.getByRole("heading", { name: "¿Cómo viene tu día, Mateo?" })).toBeVisible();
    await page.getByRole("button", { name: "Seguir" }).click();

    await expect(page.getByRole("heading", { name: "¿Con qué te puedo ayudar?" })).toBeVisible();
    await page.getByRole("button", { name: /^Productividad/ }).click();
    await page.getByRole("button", { name: "Seguir" }).click();

    await expect(
      page.getByRole("heading", { name: "Mateo, contame un poco de vos" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Seguir" }).click();

    await expect(page.getByRole("heading", { name: "Ajustemos cómo se lee." })).toBeVisible();
    await page.getByRole("button", { name: "Listo" }).click();

    // Con el perfil guardado, la guía de uso: cuatro pantallas y «Empezar».
    await expect(page.getByRole("heading", { name: "Hablame como quieras" })).toBeVisible();
    await expect(page.getByText(/Paso \d de \d/)).toHaveCount(0);
    for (let i = 0; i < 3; i += 1) {
      await page.getByRole("button", { name: "Siguiente" }).click();
    }
    await expect(page.getByRole("heading", { name: "Tenés modos" })).toBeVisible();
    await page.getByRole("button", { name: "Empezar" }).click();

    // El cierre, en la tarjeta del póster, y después Hoy.
    await expect(page.getByText("Listo, te estoy esperando.")).toBeVisible();
    await page.waitForURL(/\/hoy/, { timeout: 20_000 });
  });

  // En el celular el pie va pegado abajo con su velo y tiene que ir de lado a lado. La
  // tarjeta alinea sus hijos al inicio: con `width: auto` el pie se encogía al ancho de
  // los botones, el velo tapaba media pantalla y «Atrás» quedaba arriba de la acción.
  test("en el celular, el pie del paso va de lado a lado", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/onboarding/auth");
    await page.getByLabel("Email").fill("vos@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill("supersecreta1");
    await page.getByLabel("Repetir contraseña").fill("supersecreta1");
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(page.getByRole("heading", { name: "¿Cómo te llamo?" })).toBeVisible();

    const card = await page.locator(".y-poster-card").boundingBox();
    const veil = await page.locator(".y-onb-veil").boundingBox();
    const back = await page.getByRole("button", { name: "Atrás" }).boundingBox();
    const next = await page.getByRole("button", { name: "Seguir" }).boundingBox();
    if (!card || !veil || !back || !next) throw new Error("no se pudo medir el pie del paso");
    // El velo cubre, como mínimo, todo el ancho de la tarjeta.
    expect(veil.x).toBeLessThanOrEqual(card.x);
    expect(veil.x + veil.width).toBeGreaterThanOrEqual(card.x + card.width);
    // «Atrás» a la izquierda y la acción a la derecha, en el mismo renglón.
    expect(Math.abs(back.y + back.height / 2 - (next.y + next.height / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs(next.x + next.width - (card.x + card.width))).toBeLessThanOrEqual(1);
  });

  // El alta: la columna medida y la acción principal de ancho completo, inmediatamente
  // después de los campos y a la vista sin scroll (1440×900, la del pedido, y el celular).
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`en ${width} px, «Crear cuenta» va del ancho de los campos y a la vista`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/onboarding/auth");
      const field = await page.getByLabel("Repetir contraseña").boundingBox();
      const action = await page.getByRole("button", { name: "Crear cuenta" }).boundingBox();
      const swap = await page.getByRole("button", { name: "Iniciar sesión" }).boundingBox();
      if (!field || !action || !swap) throw new Error("no se pudo medir el alta");
      expect(Math.abs(action.x - field.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(action.width - field.width)).toBeLessThanOrEqual(1);
      // Debajo de los campos, a un paso de aire (24 px de la grilla), y entera en pantalla.
      expect(action.y - (field.y + field.height)).toBeLessThanOrEqual(40);
      expect(action.y + action.height).toBeLessThanOrEqual(height);
      // El cambio a iniciar sesión, al pie: después de la acción.
      expect(swap.y).toBeGreaterThan(action.y + action.height);
    });
  }

  // Los pasos que traen su propio botón usan el `Button` de siempre: adentro del pie
  // toma la forma de píldora de los botones del kit, así no cambia de un paso a otro.
  test("la acción del paso tiene la forma de los botones del kit", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await page.getByLabel("Email").fill("vos@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill("supersecreta1");
    await page.getByLabel("Repetir contraseña").fill("supersecreta1");
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(page.getByRole("heading", { name: "¿Cómo te llamo?" })).toBeVisible();
    const radius = (name: string) =>
      page.getByRole("button", { name }).evaluate((el) => getComputedStyle(el).borderRadius);
    expect(await radius("Seguir")).toBe(await radius("Atrás"));
  });

  for (const theme of ["light", "dark"] as const) {
    test(`/onboarding/auth en ${theme === "light" ? "Marfil" : "Noche"} no tiene violations que gateen`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await seedTheme(page, theme);
      await page.goto("/onboarding/auth");
      await expect(page.getByRole("heading", { name: "Creá tu cuenta" })).toBeVisible();
      const violations = await gatedViolations(page);
      expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
    });
  }
});

test.describe("memoria — la red y la hoja del recuerdo", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
  });

  test("tocar un recuerdo abre su hoja por la URL y Escape la cierra", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    await expect(page.getByRole("heading", { name: "Lo que recuerdo de vos" })).toBeVisible();
    await expect(page.getByRole("group", { name: /Red de recuerdos/ })).toBeVisible();
    await page
      .getByRole("list")
      .getByRole("button", { name: /tesis por el capítulo 3/ })
      .click();
    await expect(page).toHaveURL(new RegExp(`recuerdo=${TESIS}&capa=semantic`));
    const sheet = page.getByRole("dialog", { name: "Recuerdo" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Corregir" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/memoria$/);
  });

  test("una costumbre abre su hoja con el UUID en la URL, nunca con su `key`", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    await page
      .getByRole("list")
      .getByRole("button", { name: /Foco horario/ })
      .click();
    await expect(page.getByRole("dialog", { name: "Recuerdo" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`recuerdo=${FOCO_ID}&capa=procedural`));
    expect(page.url()).not.toContain(FOCO_KEY);
  });

  test("el detalle viejo de una costumbre va a Memoria sin su `key`", async ({ page }) => {
    // `next dev` compila la ruta dinámica la primera vez: con la máquina cargada tarda.
    await page.goto(`/memoria/${FOCO_KEY}?capa=procedural`);
    await expect(page).toHaveURL(/\/memoria$/, { timeout: 30_000 });
  });

  test("la red se recorre con las flechas y Enter abre la hoja", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    const net = page.getByRole("group", { name: /Red de recuerdos/ });
    const stop = net.locator('[role="button"][tabindex="0"]');
    await expect(stop).toHaveCount(1);
    await stop.focus();
    const before = await stop.getAttribute("aria-label");
    await page.keyboard.press("ArrowRight");
    const focused = net.locator('[role="button"]:focus');
    await expect(focused).toHaveAttribute("aria-current", "true");
    expect(await focused.getAttribute("aria-label")).not.toBe(before);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Recuerdo" })).toBeVisible();
  });

  test("al pasar a un recuerdo cercano y cerrar, el foco vuelve a quien abrió", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    const row = page.getByRole("list").getByRole("button", { name: /tesis por el capítulo 3/ });
    await row.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Recuerdo" });
    await sheet.getByRole("button", { name: /marco teórico/ }).press("Enter");
    await expect(page).not.toHaveURL(new RegExp(TESIS));
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(row).toBeFocused();
  });

  test("abierta por un enlace: al pasar a otro y cerrar, el foco va al buscador", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/memoria?recuerdo=${TESIS}&capa=semantic`);
    const sheet = page.getByRole("dialog", { name: "Recuerdo" });
    await sheet.getByRole("button", { name: /marco teórico/ }).press("Enter");
    await expect(page).not.toHaveURL(new RegExp(TESIS));
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("searchbox", { name: "Buscar un recuerdo" })).toBeFocused();
  });

  // Mientras entra, el foco cae en un botón que todavía está afuera de la pantalla: el
  // navegador no puede correr la hoja para mostrarlo.
  test("al entrar, la hoja no se corre de costado", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    const row = page.getByRole("list").getByRole("button", { name: /tesis por el capítulo 3/ });
    // Se empieza a mirar antes del clic y se cuenta desde que la hoja existe.
    const watching = page.evaluate(async () => {
      const seen: number[] = [];
      while (seen.length < 40) {
        await new Promise((r) => requestAnimationFrame(r));
        const sheet = document.querySelector("dialog[open]");
        if (sheet) seen.push(sheet.scrollLeft);
      }
      return Math.max(...seen);
    });
    await row.click();
    const max = await watching;
    await expect(page.getByRole("dialog", { name: "Recuerdo" })).toBeVisible();
    expect(max).toBe(0);
  });

  test("con letra muy grande y poca altura, los botones quedan a la vista", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 500 });
    await page.goto(`/memoria?recuerdo=${TESIS}&capa=semantic`);
    const sheet = page.getByRole("dialog", { name: "Recuerdo" });
    await expect(sheet.getByRole("button", { name: "Corregir" })).toBeVisible();
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await expect(sheet.getByRole("button", { name: "Corregir" })).toBeInViewport({ ratio: 1 });
  });

  test("el detalle viejo `/memoria/<id>` abre la misma hoja", async ({ page }) => {
    await page.goto(`/memoria/${TESIS}?capa=semantic`);
    await expect(page).toHaveURL(new RegExp(`/memoria\\?recuerdo=${TESIS}&capa=semantic`), {
      timeout: 30_000,
    });
    await expect(page.getByRole("dialog", { name: "Recuerdo" })).toBeVisible();
  });

  test("los filtros del rincón dejan una sola capa", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/memoria");
    const list = page.getByRole("list");
    const fact = list.getByRole("button", { name: /tesis por el capítulo 3/ });
    // Esperar la lista antes de contar.
    await expect(fact).toBeVisible();
    const all = await list.getByRole("button").count();
    await page.getByRole("button", { name: "Momentos", exact: true }).click();
    // Un hecho no pasa el filtro de momentos.
    await expect(fact).toBeHidden();
    await expect.poll(() => list.getByRole("button").count()).toBeLessThan(all);
  });

  for (const width of WIDTHS) {
    for (const theme of ["light", "dark"] as const) {
      test(`/memoria a ${width} px en ${theme === "light" ? "Marfil" : "Noche"} no tiene violations que gateen`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await seedTheme(page, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/memoria");
        await expect(page.getByRole("group", { name: /Red de recuerdos/ })).toBeVisible();
        const violations = await gatedViolations(page);
        expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
      });
    }
  }
});

test.describe("vos — ajustes con la cuenta", () => {
  test.beforeEach(async ({ page }) => {
    await seedOnboarded(page);
  });

  test("un interruptor de la cuenta manda solo ese ajuste y queda al recargar `me`", async ({
    page,
  }) => {
    await page.goto("/tu");
    await expect(page.getByRole("heading", { level: 1, name: "Mateo" })).toBeVisible();
    const handsFree = page.getByRole("switch", { name: "Manos libres" });
    // Hasta que llega la cuenta va deshabilitado.
    await expect(handsFree).toBeEnabled();
    await expect(handsFree).toHaveAttribute("aria-checked", "false");
    const patch = page.waitForRequest(
      (r) => r.method() === "PATCH" && r.url().endsWith("/v1/users/me"),
    );
    await handsFree.click();
    expect((await patch).postDataJSON()).toEqual({ preferences: { hands_free: true } });
    // Después del PATCH core invalida `me` y lo vuelve a pedir. Se espera la
    // RESPUESTA de esa recarga (que se arma recién ahora, después del PATCH):
    // trae lo guardado y el interruptor se dibuja con eso, no con lo que dejó el PATCH.
    const reloaded = await page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().endsWith("/v1/auth/me"),
    );
    expect((await reloaded.json()).preferences.hands_free).toBe(true);
    await expect(handsFree).toHaveAttribute("aria-checked", "true");
  });

  test("borrar la cuenta y cerrar sesión piden confirmación", async ({ page }) => {
    await page.goto("/tu");
    await page.getByRole("button", { name: "Borrar cuenta" }).click();
    const account = page.getByRole("dialog", { name: "Borrar mi cuenta" });
    await expect(account).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(account).toBeHidden();

    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    const modal = page.getByRole("alertdialog", { name: "¿Cerrar sesión?" });
    await expect(modal).toBeVisible();
    await modal.getByRole("button", { name: "Cancelar" }).click();
    await expect(modal).toBeHidden();
    await expect(page).toHaveURL(/\/tu$/);
  });

  // El interruptor mide 26 px de alto y el botón chico 32, pero el dedo necesita 44:
  // la zona de toque sobresale del control, como en el resto del kit.
  test("en el celular, los interruptores y los botones chicos se tocan en 44 px de alto", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/tu");
    for (const control of [
      page.getByRole("switch", { name: "Manos libres" }),
      page.getByRole("button", { name: "Cerrar sesión" }),
      page.getByRole("button", { name: "Ver cómo usar Ynara" }),
    ]) {
      await expect(control).toBeVisible();
      const toca = await control.evaluate((el) => {
        el.scrollIntoView({ block: "center" });
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        return [y - 21, y + 21].every((punto) => {
          const hit = document.elementFromPoint(x, punto);
          return hit === el || el.contains(hit);
        });
      });
      expect(toca).toBe(true);
    }
  });

  for (const width of WIDTHS) {
    for (const theme of ["light", "dark"] as const) {
      test(`/tu a ${width} px en ${theme === "light" ? "Marfil" : "Noche"} no tiene violations que gateen`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await seedTheme(page, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/tu");
        await expect(page.getByRole("heading", { level: 1, name: "Mateo" })).toBeVisible();
        // Se mide con la cuenta cargada: mientras llega, lo que vive en ella va
        // deshabilitado (y atenuado), y axe no ve el `disabled` heredado del fieldset.
        await expect(page.getByRole("switch", { name: "Pausar la memoria" })).toBeEnabled();
        // Y asentada: sin la atenuación de «deshabilitado» ni transiciones de color.
        await expect
          .poll(() =>
            page.locator(".y-vos-fieldset").evaluate((el) => getComputedStyle(el).opacity),
          )
          .toBe("1");
        await page.waitForTimeout(300);
        const violations = await gatedViolations(page);
        expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
      });
    }
  }
});
