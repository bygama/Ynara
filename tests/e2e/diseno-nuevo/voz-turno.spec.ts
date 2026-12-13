import { expect, test } from "@playwright/test";
import { seedOnboarded } from "./seed";

/**
 * Un turno de voz entero con un micrófono de mentira (Chromium genera un tono):
 * la toma sube a `/v1/voice/*` (MSW), lo que dijiste aparece transcripto al
 * terminar, Ynara responde y lee, y el turno queda en el chat. Va en su archivo
 * porque el micrófono falso se pide al lanzar el navegador.
 */
test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

/** Lo que devuelve el STT del mock (`voiceMocks.ts → MOCK_TRANSCRIPT`). */
const TRANSCRIPT = "Hola Ynara, ¿qué tengo para hoy?";

for (const width of [375, 1440]) {
  test(`a ${width} px: hablar, ver la transcripción y la respuesta, y encontrar el turno en el chat`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedOnboarded(page);
    await page.setViewportSize({ width, height: 860 });
    await page.goto("/hoy");
    await page.locator(width < 900 ? ".y-ask" : ".y-notch-btn").click();

    const voice = page.getByRole("dialog", { name: "Hablar con Ynara" });
    await expect(voice).toBeVisible();
    // Al entrar ya escucha; una toma de menos de medio segundo no se sube.
    const stop = voice.getByRole("button", { name: "Terminar y mandar" });
    await expect(stop).toBeVisible();
    await page.waitForTimeout(900);
    await stop.click();

    await expect(voice.getByText(`«${TRANSCRIPT}»`)).toBeVisible();
    await expect(voice.locator(".y-voz-reply")).not.toBeEmpty();
    await page.screenshot({ path: test.info().outputPath(`voz-${width}.png`) });

    await voice.getByRole("button", { name: "Cerrar la voz" }).click();
    await expect(voice).toBeHidden();
    // Se habló desde Hoy: el aviso lleva a la charla, que quedó guardada.
    await page.getByRole("button", { name: "Ver", exact: true }).click();
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    await expect(page.getByText(TRANSCRIPT).first()).toBeVisible();
  });
}
