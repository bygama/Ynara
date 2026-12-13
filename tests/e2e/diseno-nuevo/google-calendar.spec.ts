import { expect, test } from "@playwright/test";
import { gatedViolations } from "../axe-utils";

/**
 * ADR-041 en el onboarding del diseño nuevo. El servidor de este config no tiene
 * `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, así que el paso «Traé tu calendario» NO se ofrece: acá
 * se prueba que el recorrido sigue en 6 pasos sin él, y el arreglo del alta en el celular
 * (la acción principal a la vista sin scrollear). El paso conectado, con la API de Google
 * simulada, está cubierto por Vitest (`CalendarStep.test.tsx`).
 */
test.describe("alta en el celular (375×812)", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("«Crear cuenta» se ve sin scrollear, también con el campo de invitación abierto", async ({
    page,
  }) => {
    await page.goto("/onboarding/auth");
    const create = page.getByRole("button", { name: "Crear cuenta" });
    await expect(create).toBeVisible();
    const box = await create.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(812);

    await page.getByRole("button", { name: "Tengo un código de invitación" }).click();
    await expect(page.getByLabel("Código de invitación")).toBeVisible();
    const open = await create.boundingBox();
    expect((open?.y ?? 0) + (open?.height ?? 0)).toBeLessThanOrEqual(812);
  });

  test("un campo enfocado no queda detrás de la acción fija", async ({ page }) => {
    await page.goto("/onboarding/auth");
    await page.getByLabel("Repetir contraseña").focus();
    const field = await page.getByLabel("Repetir contraseña").boundingBox();
    const create = await page.getByRole("button", { name: "Crear cuenta" }).boundingBox();
    expect(field && create && field.y + field.height <= create.y + 1).toBe(true);
  });

  test("la acción fija lleva el velo del kit, que en pantallas anchas no se dibuja", async ({
    page,
  }) => {
    await page.goto("/onboarding/auth");
    await expect(page.locator(".y-onb-veil")).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(".y-onb-veil")).toBeHidden();
  });

  test("sin Client ID, el alta y el nombre siguen siendo 1 y 2 de 6, y axe no gatea", async ({
    page,
  }) => {
    await page.goto("/onboarding/auth");
    await expect(page.getByText("Paso 1 de 6")).toBeVisible();
    await expect(page.getByRole("button", { name: "Conectar Google Calendar" })).toHaveCount(0);
    const violations = await gatedViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  });
});
