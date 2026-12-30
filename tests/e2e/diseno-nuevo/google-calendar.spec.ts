import { expect, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";

/**
 * ADR-041 en el onboarding del diseño nuevo. El servidor de este config no tiene
 * `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, así que el paso «Traé tu calendario» NO se ofrece: acá
 * se prueba que el recorrido sigue en 3 pasos sin él, y el arreglo del alta en el celular
 * (la acción principal a la vista sin scrollear). El paso conectado, con la API de Google
 * simulada, está cubierto por Vitest (`CalendarStep.test.tsx`).
 */
test.describe("alta en escritorio (1280×800)", () => {
  // Sin movimiento: la tarjeta del paso entra subiendo 12 px y la medida no puede
  // depender de en qué momento de esa entrada se toma.
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });

  test("«Crear cuenta» se ve sin scrollear", async ({ page }) => {
    await page.goto("/onboarding/auth");
    const create = page.getByRole("button", { name: "Crear cuenta" });
    await expect(create).toBeVisible();
    const box = await create.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(800);
  });

  test("los pasos arrancan a la misma altura: el del nombre no baja al pie", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await page.getByLabel("Email").fill("vos@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill("supersecreta1");
    await page.getByLabel("Repetir contraseña").fill("supersecreta1");
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    const nameTitle = page.getByRole("heading", { level: 1, name: "¿Cómo te llamo?" });
    await expect(nameTitle).toBeVisible();
    const nameTop = (await nameTitle.boundingBox())?.y ?? 0;
    await page.getByLabel("Tu nombre").fill("Mateo");
    await page.getByRole("button", { name: "Seguir" }).click();
    const modesTitle = page.getByRole("heading", { level: 1, name: "¿Con qué te puedo ayudar?" });
    await expect(modesTitle).toBeVisible();
    const modesTop = (await modesTitle.boundingBox())?.y ?? 0;
    expect(Math.abs(nameTop - modesTop)).toBeLessThanOrEqual(2);
  });
});

test.describe("alta en el celular (375×812)", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("«Crear cuenta» se ve sin scrollear, y el alta no ofrece un código de invitación", async ({
    page,
  }) => {
    await page.goto("/onboarding/auth");
    const create = page.getByRole("button", { name: "Crear cuenta" });
    await expect(create).toBeVisible();
    const box = await create.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(812);

    await expect(page.getByText(/código de invitación/i)).toHaveCount(0);
  });

  test("un campo enfocado no queda detrás de la acción fija", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await page.getByLabel("Repetir contraseña").focus();
    const field = await page.getByLabel("Repetir contraseña").boundingBox();
    const create = await page.getByRole("button", { name: "Crear cuenta" }).boundingBox();
    expect(field && create && field.y + field.height <= create.y + 1).toBe(true);
  });

  test("la acción fija lleva el velo del kit, que solo se dibuja pegada", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await expect(page.locator(".y-onb-foot > .y-onb-veil")).toHaveCount(1);
    // El alta entra entera en una pantalla ancha: la acción no queda pegada y el velo
    // no se dibuja.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(".y-onb-veil")).toBeHidden();
  });

  test("sin Client ID, el alta y el nombre siguen siendo 1 y 2 de 3, y axe no gatea", async ({
    page,
  }) => {
    await page.goto("/onboarding/auth");
    await expect(page.getByText("Paso 1 de 3")).toBeVisible();
    await expect(page.getByRole("button", { name: "Conectar Google Calendar" })).toHaveCount(0);
    const violations = await gatedViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  });
});
