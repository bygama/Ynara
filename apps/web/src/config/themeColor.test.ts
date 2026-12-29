import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

/** El primer valor de `name` después de que empieza la regla `selector`. */
function tokenAfter(selector: RegExp, name: string): string | undefined {
  return new RegExp(`${name}\\s*:\\s*(#[0-9a-f]{6})`, "i").exec(
    css.slice(css.search(selector)),
  )?.[1];
}

async function load(newDesign: boolean) {
  vi.resetModules();
  vi.doMock("@/lib/features", () => ({ FEATURES: { newDesign } }));
  return import("./themeColor");
}

afterEach(() => {
  vi.doUnmock("@/lib/features");
  delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.remove();
});

describe("color de la barra del navegador", () => {
  it("es el lienzo de cada tema del diseño nuevo", async () => {
    const { THEME_COLORS } = await load(true);
    expect(THEME_COLORS.light).toBe(tokenAfter(/html\[data-ui="v2"\]\s*\{/, "--bg"));
    expect(THEME_COLORS.dark).toBe(tokenAfter(/html\[data-ui="v2"\]\.theme-dark\s*\{/, "--bg"));
  });

  it("y el del diseño de siempre", async () => {
    const { THEME_COLORS } = await load(false);
    expect(THEME_COLORS.light).toBe(tokenAfter(/@theme|:root/, "--color-bg-canvas"));
    expect(THEME_COLORS.dark).toBe(tokenAfter(/html\.theme-dark\s*\{/, "--color-bg-canvas"));
  });

  it("cambia con el tema, en una sola etiqueta", async () => {
    const { applyThemeColor, THEME_COLORS } = await load(true);
    document.documentElement.dataset.theme = "light";
    applyThemeColor();
    document.documentElement.dataset.theme = "dark";
    applyThemeColor();
    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    expect(metas).toHaveLength(1);
    expect(metas[0]?.content).toBe(THEME_COLORS.dark);
  });
});
