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
    const stepped = block(kit, /@container fanslot \(min-height: 26\.75rem\)\s*\{/);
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

describe("diseño nuevo — Noche profunda sin fondo, su foco y el segmentado oscuro", () => {
  const surface = tokens(block(kit, /\.y-surface-noche\s*\{/));
  const panelBody = block(kit, /\.y-panel-noche\s*\{/);
  const panel = tokens(panelBody);
  const BASES = () => [light["noche-profunda"] as string, light["noche-profunda-2"] as string];

  it("`.y-panel-noche` lleva las mismas tintas que `.y-surface-noche` y no pinta fondo", () => {
    for (const name of [
      "ink",
      "ink-deep",
      "ink-soft",
      "ink-muted",
      "ink-faint",
      "accent-text",
      "rule",
      "rule-strong",
    ]) {
      expect(panel[name], name).toBeDefined();
      expect(panel[name], name).toBe(surface[name]);
    }
    expect(panelBody).not.toMatch(/background/);
  });

  it("con alto contraste, adentro de Noche suben las tintas igual que en el tema Noche", () => {
    const hc = tokens(
      block(
        kit,
        /html\[data-ui="v2"\]\.theme-high-contrast :is\(\.y-surface-noche, \.y-panel-noche\)\s*\{/,
      ),
    );
    for (const name of ["ink-soft", "ink-muted", "rule", "rule-strong"]) {
      expect(hc[name], name).toBe(highContrast.dark[name]);
    }
    for (const base of BASES()) {
      expect(contrast(hc["ink-soft"] as string, base)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("el anillo de foco adentro de Noche usa sus tintas y va antes que el de marca", () => {
    const noche =
      /html\[data-ui="v2"\] :is\(\.y-surface-noche, \.y-panel-noche\) :focus-visible\s*\{([^}]*)\}/.exec(
        css,
      );
    expect(noche?.[1]).toMatch(/2px var\(--noche-profunda\)/);
    expect(noche?.[1]).toMatch(/4px var\(--accent-text\)/);
    expect(css.indexOf(".y-panel-noche) :focus-visible")).toBeLessThan(
      css.indexOf(".y-brand-surface :focus-visible"),
    );
  });

  it("el anillo de Noche pasa 3:1 (no texto) sobre el fondo y sobre la esquina encendida, con cada tinte", () => {
    const ring = surface["accent-text"] as string;
    const corner = Number.parseFloat(dark["corner-tint"] as string) / 100;
    // La capa más clara de `--grad-noche` (el resplandor azul), en su centro: el peor caso.
    const glow = /rgb\(92 111 179 \/ [\d.]+\)/.exec(light["grad-noche"] as string)?.[0];
    expect(glow).toBeDefined();
    const grounds = BASES().flatMap((base) => [base, flatten(glow as string, base)]);
    for (const ground of grounds) {
      expect(contrast(ring, ground), `anillo sobre ${ground}`).toBeGreaterThanOrEqual(3);
      for (const mode of MODES) {
        const lit = mix(light[`tint-${mode}`] as string, corner, ground);
        expect(
          contrast(ring, lit),
          `anillo sobre la esquina de ${mode} (${ground})`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
    // El de antes (azul plano del <html> en Marfil) no pasaba: por eso este cambio.
    expect(contrast(light.accent as string, light["noche-profunda"] as string)).toBeLessThan(3);
  });

  it("segmentado oscuro: rótulo y elegido AA sobre sus capas, en las dos Noches", () => {
    const layer = (body: string) =>
      Number(/color-mix\(in srgb, var\(--ink-deep\) (\d+)%, transparent\)/.exec(body)?.[1]) / 100;
    const track = layer(block(kit, /\.y-seg\.is-dark\s*\{/));
    const thumb = layer(block(kit, /\.y-seg\.is-dark \.y-seg-ind\s*\{/));
    expect(track).toBeGreaterThan(0);
    expect(thumb).toBeGreaterThan(0);
    const white = surface["ink-deep"] as string;
    for (const base of BASES()) {
      const trackBg = mix(white, track, base);
      const thumbBg = mix(white, thumb, trackBg);
      expect(
        contrast(surface["ink-soft"] as string, trackBg),
        `rótulo en ${base}`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrast(white, thumbBg), `elegido en ${base}`).toBeGreaterThanOrEqual(4.5);
    }
    // En el tema Noche, fuera de Noche profunda: sobre el lienzo y el suave.
    for (const base of [dark.bg as string, dark.soft as string]) {
      const trackBg = mix(dark["ink-deep"] as string, track, base);
      const thumbBg = mix(dark["ink-deep"] as string, thumb, trackBg);
      expect(
        contrast(dark["ink-soft"] as string, trackBg),
        `rótulo en ${base}`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(dark["ink-deep"] as string, thumbBg),
        `elegido en ${base}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("diseño nuevo — el gradiente de la superficie de marca sigue a un --tint en línea", () => {
  /** El valor de `--grad-brand` en un bloque, sin espacios de más. */
  const grad = (body: string) => (tokens(body)["grad-brand"] ?? "").replace(/\s+/g, " ").trim();

  it("`.y-brand-surface` redeclara `--grad-brand` con la misma fórmula que globals.css", () => {
    const surface = grad(block(kit, /\.y-brand-surface\s*\{/));
    expect(surface).not.toBe("");
    expect(surface).toBe(grad(block(css, /html\[data-ui="v2"\]\s*\{/)));
    // La fórmula lee el tinte del propio elemento (no un color fijo).
    expect(surface).toContain("var(--tint) 0%");
  });

  it("`.y-brand-fill` también la redeclara, con la misma fórmula", () => {
    const fill = grad(block(kit, /\.y-brand-fill\s*\{/));
    expect(fill).not.toBe("");
    expect(fill).toBe(grad(block(css, /html\[data-ui="v2"\]\s*\{/)));
  });

  it("blanco y secundario pasan AA en las dos puntas del gradiente, con cada tinte", () => {
    const formula = grad(block(kit, /\.y-brand-surface\s*\{/));
    const share =
      Number(/color-mix\(in srgb, var\(--tint\) (\d+)%, var\(--c-profundo\)\)/.exec(formula)?.[1]) /
      100;
    expect(share).toBeGreaterThan(0);
    const deep = resolve("var(--c-profundo)", light);
    for (const mode of MODES) {
      const tint = light[`tint-${mode}`] as string;
      for (const stop of [tint, mix(tint, share, deep)]) {
        expect(contrast("#ffffff", stop), `blanco en ${mode} (${stop})`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          contrast(light["on-brand-soft"] as string, stop),
          `secundario en ${mode} (${stop})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("diseño nuevo — foco visible", () => {
  it("sobre la superficie de marca el anillo es blanco, separado por el tinte", () => {
    expect(css).toMatch(/\.y-brand-surface :focus-visible[^{]*\{[^}]*var\(--on-brand\)/);
  });

  it("adentro del relleno de marca (la voz) el anillo también es blanco", () => {
    expect(css).toMatch(/\.y-brand-fill :focus-visible[^{]*\{[^}]*var\(--on-brand\)/);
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
