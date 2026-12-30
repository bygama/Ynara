import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { THEME_COLORS } from "@/config/themeColor";
import manifest from "./manifest";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "..", "..", "public");

/** Ancho y alto reales de un PNG: están en su cabecera, en los bytes 16 a 23. */
function pngSize(file: string): string {
  const header = readFileSync(file);
  return `${header.readUInt32BE(16)}x${header.readUInt32BE(20)}`;
}

describe("manifest de la web instalable", () => {
  const data = manifest();
  const icons = data.icons ?? [];

  it("trae lo que pide el navegador para ofrecer «Instalar»", () => {
    expect(data.name).toBe("Ynara");
    expect(data.short_name).toBe("Ynara");
    expect(data.start_url).toBe("/");
    expect(data.display).toBe("standalone");
    // Chrome pide un ícono de 192 px y otro de 512 px.
    const sizes = icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
  });

  it("trae un ícono que Android puede recortar con la forma del teléfono", () => {
    expect(icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  it("cada ícono existe en public/ y mide lo que dice", () => {
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      const file = join(publicDir, icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      expect(pngSize(file), icon.src).toBe(icon.sizes);
    }
  });

  it("abre con el lienzo del tema de fábrica (Noche, en el diseño de siempre)", () => {
    const css = readFileSync(join(here, "globals.css"), "utf8");
    const dark = css.slice(css.search(/html\.theme-dark\s*\{/));
    const canvas = /--color-bg-canvas\s*:\s*(#[0-9a-f]{6})/i.exec(dark)?.[1];

    expect(canvas).toBeDefined();
    expect(THEME_COLORS.dark).toBe(canvas);
    expect(data.background_color).toBe(canvas);
    expect(data.theme_color).toBe(canvas);
  });

  it("los accesos del ícono son del diseño nuevo, y llevan a páginas que existen", async () => {
    expect(data).not.toHaveProperty("shortcuts");
    vi.resetModules();
    vi.doMock("@/lib/features", () => ({ FEATURES: { newDesign: true } }));
    const { default: newManifest } = await import("./manifest");
    vi.doUnmock("@/lib/features");
    const urls = (newManifest().shortcuts ?? []).map((s) => s.url);
    expect(urls).toEqual(["/hablar", "/hoy", "/recordar"]);
    for (const url of urls) {
      expect(existsSync(join(here, "(app)", url, "page.tsx")), url).toBe(true);
    }
  });
});
