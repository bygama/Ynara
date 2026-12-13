import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Los tokens del diseño nuevo (`html[data-ui="v2"]`) con la misma intención que
 * los guards del tema de siempre: contraste AA medido, foco visible en todas las
 * superficies y menos movimiento respetado. Estático: vitest corre sin CSS.
 */

const here = dirname(fileURLToPath(import.meta.url));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(readFileSync(join(here, "globals.css"), "utf8"));
const kit = strip(readFileSync(join(here, "..", "styles", "kit.css"), "utf8"));

/** El contenido del primer bloque que abre `opening` (llaves balanceadas). */
function block(source: string, opening: RegExp): string {
  const match = opening.exec(source);
  if (!match) throw new Error(`No está el bloque ${opening}`);
  const open = match.index + match[0].length - 1;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`Bloque ${opening} sin cerrar`);
}

function tokens(body: string): Record<string, string> {
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1] ?? "", (m[2] ?? "").trim()]),
  );
}

type RGB = [number, number, number];
function parseColor(value: string): { rgb: RGB; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = Number.parseInt(hex[1] ?? "0", 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+))?\s*\)$/.exec(value);
  if (rgb) {
    return {
      rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])],
      alpha: rgb[4] === undefined ? 1 : Number(rgb[4]),
    };
  }
  throw new Error(`Color que el test no lee: ${value}`);
}
const over = (fg: string, bg: string): RGB => {
  const f = parseColor(fg);
  const b = parseColor(bg).rgb;
  return f.rgb.map((c, i) => c * f.alpha + (b[i] ?? 0) * (1 - f.alpha)) as RGB;
};
const luminance = ([r, g, b]: RGB) => {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
function contrast(fg: string, bg: string): number {
  const a = luminance(over(fg, bg));
  const b = luminance(parseColor(bg).rgb);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const light = tokens(block(css, /html\[data-ui="v2"\]\s*\{/));
const dark = { ...light, ...tokens(block(css, /html\[data-ui="v2"\]\.theme-dark\s*\{/)) };

describe("diseño nuevo — contraste AA (DESIGN.md §2.7)", () => {
  for (const [name, theme] of [
    ["Marfil", light],
    ["Noche", dark],
  ] as const) {
    it(`${name}: tinta, secundario, acento de texto y error pasan 4,5:1 sobre lienzo, superficie y suave`, () => {
      for (const surface of ["bg", "surface", "soft"]) {
        for (const ink of ["ink", "ink-deep", "ink-soft", "accent-text", "error"]) {
          const ratio = contrast(theme[ink] as string, theme[surface] as string);
          expect(ratio, `${ink} sobre ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  it("el texto blanco pasa AA sobre el tinte de cada modo (la superficie de marca)", () => {
    for (const mode of ["productividad", "estudio", "bienestar", "vida", "memoria"]) {
      const tint = light[`tint-${mode}`] as string;
      expect(contrast("#ffffff", tint), `blanco sobre ${mode}`).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(light["on-brand-soft"] as string, tint),
        `secundario sobre ${mode}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("el botón de acento lleva texto AA", () => {
    expect(contrast(light["on-accent"] as string, light.accent as string)).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});

/** `color-mix(in srgb, a p%, b)`, en sRGB. */
const mix = (a: string, p: number, b: string): string => {
  const ca = parseColor(a).rgb;
  const cb = parseColor(b).rgb;
  const out = ca.map((c, i) => Math.round(c * p + (cb[i] ?? 0) * (1 - p)));
  return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
};
const flatten = (fg: string, bg: string): string => {
  const out = over(fg, bg).map((c) => Math.round(c));
  return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
};
/** El valor de un token (`var(--x)` → su valor en `theme`). */
const resolve = (value: string, theme: Record<string, string>): string => {
  const ref = /^var\(--([\w-]+)\)$/.exec(value.trim());
  return ref ? resolve(theme[ref[1] ?? ""] ?? "", theme) : value.trim();
};
const MODES = ["productividad", "estudio", "bienestar", "vida", "memoria"];
const highContrast = {
  light: { ...light, ...tokens(block(css, /html\[data-ui="v2"\]\.theme-high-contrast\s*\{/)) },
  dark: {
    ...dark,
    ...tokens(block(css, /html\[data-ui="v2"\]\.theme-dark\.theme-high-contrast\s*\{/)),
  },
};

describe("diseño nuevo — contraste medido de los casos de DESIGN.md v6 §2.8", () => {
  it("el campo sobre la superficie de marca: texto y placeholder AA sobre cada tinte", () => {
    const rule = block(kit, /\.y-brand-surface \.y-input\s*\{/);
    const layer = /background:\s*(rgb\([^)]+\))/.exec(rule)?.[1] ?? "";
    const placeholder = /color:\s*([^;]+);/.exec(
      block(kit, /\.y-brand-surface \.y-input::placeholder\s*\{/),
    )?.[1];
    const textColor = resolve(/^\s*color:\s*([^;]+);/m.exec(rule)?.[1] ?? "", light);
    const placeholderColor = resolve(placeholder ?? "", light);
    for (const mode of MODES) {
      const field = flatten(layer, light[`tint-${mode}`] as string);
      expect(contrast(textColor, field), `texto en ${mode}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(placeholderColor, field), `placeholder en ${mode}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("el subtítulo del abanico escalonado sobre el tinte al 9, 18 y 27 % con el suave", () => {
    const stepped = block(kit, /@container fanslot \(min-height: 380px\)\s*\{/);
    const sub = /\.y-fcard-sub\s*\{\s*color:\s*([^;]+);/.exec(stepped)?.[1] ?? "--ink-soft";
    const color = resolve(sub, light);
    for (const mode of MODES) {
      for (const p of [0.09, 0.18, 0.27]) {
        const card = mix(light[`tint-${mode}`] as string, p, light.soft as string);
        expect(contrast(color, card), `${mode} al ${p * 100}%`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("el error sobre el canal del marco", () => {
    expect(contrast(light.error as string, light.canal as string)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.error as string, dark.canal as string)).toBeGreaterThanOrEqual(4.5);
  });

  it("el acento de texto sobre el canal y afuera del marco, en los dos temas", () => {
    for (const theme of [light, dark]) {
      for (const bg of ["canal", "frame-out"]) {
        expect(
          contrast(theme["accent-text"] as string, theme[bg] as string),
          bg,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("alto contraste: el secundario pasa también sobre el canal", () => {
    for (const theme of [highContrast.light, highContrast.dark]) {
      for (const bg of ["bg", "surface", "soft", "canal"]) {
        expect(
          contrast(theme["ink-soft"] as string, theme[bg] as string),
          bg,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("Noche profunda: azul de texto y secundario (.74) AA; la esquina no pasa del tope", () => {
    for (const base of [light["noche-profunda"], light["noche-profunda-2"]]) {
      expect(contrast("#a9b9e6", base as string)).toBeGreaterThanOrEqual(4.5);
      expect(contrast("rgb(243 240 234 / 0.74)", base as string)).toBeGreaterThanOrEqual(4.5);
    }
    expect(Number.parseFloat(light["corner-tint"] as string)).toBeLessThanOrEqual(35);
    expect(Number.parseFloat(dark["corner-tint"] as string)).toBeLessThanOrEqual(55);
  });
});

describe("diseño nuevo — foco visible", () => {
  it("sobre la superficie de marca el anillo es blanco, separado por el tinte", () => {
    expect(css).toMatch(/\.y-brand-surface :focus-visible[^{]*\{[^}]*var\(--on-brand\)/);
  });

  it("con alto contraste forzado, el foco es el del sistema", () => {
    expect(css).toMatch(
      /@media \(forced-colors: active\)\s*\{\s*html\[data-ui="v2"\] :focus-visible\s*\{\s*outline: 2px solid Highlight;/,
    );
  });

  it("el kit no apaga el anillo de la casa salvo en campos que lo llevan en el contenedor", () => {
    const off = [...kit.matchAll(/([^{}]+)\{[^{}]*outline:\s*none[^{}]*\}/g)].map((m) =>
      (m[1] ?? "").replace(/\s+/g, " ").trim(),
    );
    expect(off).toEqual([".y-dock input:focus-visible, .y-palette-input input:focus-visible"]);
    expect(kit).toMatch(/\.y-dock:focus-within\s*\{[^}]*--elev-focus/);
    expect(kit).toMatch(/\.y-palette-input:focus-within\s*\{[^}]*--accent-text/);
  });
});

describe("diseño nuevo — menos movimiento", () => {
  it("el tinte del modo cambia sin fundido (sistema y ajuste de Vos)", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*html\[data-ui="v2"\]:not\(\.motion-on\)\s*\{\s*transition: none;/,
    );
    expect(css).toMatch(/html\[data-ui="v2"\]\.motion-off\s*\{\s*transition: none;/);
  });

  it("el diamante queda quieto, el panel no se achica y no hay ondas ni destellos", () => {
    const reduce = block(kit, /@media \(prefers-reduced-motion: reduce\)\s*\{/);
    for (const selector of [".y-diamond > i", ".y-panel", ".y-ripple", ".y-toast-life"]) {
      expect(reduce, selector).toContain(selector);
    }
    expect(kit).toMatch(/html\.motion-off \.y-diamond > i\s*\{\s*animation: none;/);
    expect(kit).toMatch(/html\.motion-off \.y-panel\s*\{\s*scale: none;/);
  });

  it("sin !important: el ajuste «Sí» (html.motion-on) le gana al sistema", () => {
    expect(kit).not.toMatch(/!important/);
  });
});
