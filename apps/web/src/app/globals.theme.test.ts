import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODE_CLIMATE } from "@/components/ui/modes";

/**
 * Guarda la coherencia del puente de tokens entre `:root` y `@theme inline`.
 *
 * Tailwind v4 (CSS-first) solo genera utilities (`bg-*`, `text-*`, …) para los
 * tokens listados en `@theme inline`, donde cada uno re-expone una var de
 * `:root` (`--color-x: var(--color-x)`). Si un token se referencia en `@theme`
 * pero no está definido en `:root`, la utility se genera pero resuelve a vacío:
 * un bug silencioso que ningún test de componente atrapa (vitest corre con
 * `css:false`, así que el CSS computado no existe en jsdom).
 *
 * Este test estático cierra ese hueco: todo `var(--color-*)` / `var(--radius-*)`
 * referenciado en `@theme inline` debe estar definido en `:root`.
 */

const rawCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "globals.css"), "utf8");
// Sin comentarios CSS: evita que llaves dentro de un comentario rompan el balanceo de `block()`.
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

/** Devuelve el contenido (con llaves balanceadas) del primer bloque que abre `opening`. */
function block(opening: RegExp): string {
  const match = opening.exec(css);
  if (!match) throw new Error(`No se encontró el bloque \`${opening}\` en globals.css`);
  const open = match.index + match[0].length - 1; // posición de la `{`
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`Bloque \`${opening}\` sin cerrar en globals.css`);
}

const rootBlock = block(/:root\s*\{/);
const themeBlock = block(/@theme\s+inline\s*\{/);

const rootDefs = new Set([...rootBlock.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1] ?? ""));

// Solo los families que `:root` debe definir (las fuentes vienen de next/font,
// no de globals.css, así que se excluyen del chequeo).
const themeRefs = [...themeBlock.matchAll(/var\(--([\w-]+)/g)]
  .map((m) => m[1] ?? "")
  .filter((name) => name.startsWith("color-") || name.startsWith("radius-"));

describe("globals.css — puente de tokens :root ↔ @theme inline", () => {
  it("expone tokens de color y radius como utilities", () => {
    expect(themeRefs.length).toBeGreaterThan(0);
  });

  it("todo token de color/radius referenciado en @theme está definido en :root", () => {
    const faltantes = themeRefs.filter((name) => !rootDefs.has(name));
    expect(faltantes).toEqual([]);
  });

  it("define la paleta oficial v4 en :root y la expone en @theme inline", () => {
    const oficiales = [
      "color-azul",
      "color-indigo",
      "color-violaceo",
      "color-violeta",
      "color-celeste",
      "color-lavanda",
      "color-lavanda-deep",
      "color-noche",
      "color-marfil",
    ];
    const sinDefinir = oficiales.filter((t) => !rootDefs.has(t));
    const sinExponer = oficiales.filter((t) => !themeRefs.includes(t));
    expect({ sinDefinir, sinExponer }).toEqual({ sinDefinir: [], sinExponer: [] });
  });

  it("los tints de modo son color plano de la paleta oficial, no gradientes (§3.5)", () => {
    const tintEsperado: Record<string, string> = {
      productividad: "color-azul",
      estudio: "color-indigo",
      bienestar: "color-violeta",
      vida: "color-violaceo",
      memoria: "color-lavanda",
    };
    for (const [modo, token] of Object.entries(tintEsperado)) {
      expect(rootBlock).toMatch(new RegExp(`--mode-${modo}\\s*:\\s*var\\(--${token}\\)`));
    }
    // Fill: el único modo con dos tonos es Memoria (lavanda-deep, AA con blanco).
    for (const [modo, token] of Object.entries(tintEsperado)) {
      const fill = modo === "memoria" ? "color-lavanda-deep" : token;
      expect(rootBlock).toMatch(new RegExp(`--mode-${modo}-fill\\s*:\\s*var\\(--${fill}\\)`));
    }
    // Ningún tint de modo apunta a un gradiente (anti-patrón §3.4).
    expect(rootBlock).not.toMatch(/--mode-[\w-]+\s*:\s*var\(--gradient/);
  });

  it("--color-memory usa lavanda-deep (fill/texto de Memoria, AA — §3.5)", () => {
    expect(rootBlock).toMatch(/--color-memory\s*:\s*var\(--color-lavanda-deep\)/);
  });

  it("jade, ámbar y el gradiente violeta quedaron retirados (fuera del manual)", () => {
    expect(css).not.toMatch(/--color-(jade|amber)-(from|to)/);
    expect(css).not.toMatch(/--gradient-(jade|amber|violet)/);
    // Los stops legacy del violeta se retiraron en el PR #6: el logo migró a
    // los tokens oficiales (violeta/violáceo), nadie más los usaba.
    expect(css).not.toMatch(/--color-violet-(from|to)/);
  });

  it("los gradientes azules del sandbox derivan de la paleta oficial, sin stops off-palette (#186)", () => {
    // Los stops v3 (#1f66db base-to, #4b7ee6/#7ba1f4 relief) se retiraron: los
    // gradientes `--gradient-blue-*` ahora derivan de la paleta oficial
    // (azul/celeste/lavanda), los mismos pares que el clima del canvas.
    expect(css).not.toMatch(/--color-blue-(base|relief)-(from|to)/);
    expect(css).not.toMatch(/#1f66db|#4b7ee6|#7ba1f4/i);
  });

  it("define todas las duraciones de motion (ningún componente anima en 0ms)", () => {
    const duraciones = [
      "duration-instant",
      "duration-fast",
      "duration-base",
      "duration-slow",
      "duration-screen",
    ];
    const faltantes = duraciones.filter((t) => !rootDefs.has(t));
    expect(faltantes).toEqual([]);
  });
});

describe("globals.css — tema Noche (§3.1 / §16 #4)", () => {
  const darkBlock = block(/html\.theme-dark\s*\{/);
  const darkDefs = new Set([...darkBlock.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1] ?? ""));

  it("re-declara superficies, tintas, bordes, memoria, estados y elevación", () => {
    const esperados = [
      "color-bg",
      "color-bg-canvas",
      "color-bg-panel",
      "color-bg-soft",
      "color-ink",
      "color-ink-deep",
      "color-ink-soft",
      "color-ink-muted",
      "color-ink-faint",
      "color-on-dark",
      "color-border",
      "color-border-strong",
      "color-memory",
      "color-error",
      "color-error-soft",
      "color-overlay",
      "elev-1",
      "elev-2",
      "elev-3",
      "field-opacity",
    ];
    const faltantes = esperados.filter((t) => !darkDefs.has(t));
    expect(faltantes).toEqual([]);
  });

  it("usa las superficies de Noche de la escala de elevación (nunca negro puro)", () => {
    expect(darkBlock).toMatch(/--color-bg-canvas\s*:\s*#242c3f/);
    expect(darkBlock).toMatch(/--color-bg-panel\s*:\s*#2a3246/);
    expect(darkBlock).toMatch(/--color-bg\s*:\s*#323b52/);
    expect(darkBlock).toMatch(/--color-bg-soft\s*:\s*#38415a/);
    expect(darkBlock).not.toMatch(/#000\b|#000000/);
  });

  it("la tinta pasa a la familia marfil", () => {
    expect(darkBlock).toMatch(/--color-ink\s*:\s*#f3f0ea/);
    expect(darkBlock).toMatch(/--color-ink-deep\s*:\s*#ffffff/);
    // Tolerante al espaciado interno del rgb() (no hay formatter de CSS).
    // El secundario es el de DESIGN.md §2.1 (.72).
    expect(darkBlock).toMatch(/--color-ink-soft\s*:\s*rgb\(\s*243\s+240\s+234\s*\/\s*0\.72\s*\)/);
  });

  it("el overlay de Noche es la noche profunda de DESIGN.md §2.6", () => {
    expect(darkBlock).toMatch(/--color-overlay\s*:\s*rgb\(\s*15\s+19\s+30\s*\/\s*0?\.55\s*\)/);
  });

  it("el texto sobre un relleno claro de Noche es Noche (tinta y error)", () => {
    expect(darkBlock).toMatch(/--color-on-ink\s*:\s*#242c3f/);
    expect(darkBlock).toMatch(/--color-on-error\s*:\s*#242c3f/);
  });

  it("--color-memory en Noche vuelve al lavanda claro (§3.5)", () => {
    expect(darkBlock).toMatch(/--color-memory\s*:\s*var\(--color-lavanda\)/);
  });

  it("todo token re-declarado en Noche existe también en :root (sin tokens nuevos)", () => {
    const soloEnDark = [...darkDefs].filter((t) => !rootDefs.has(t));
    expect(soloEnDark).toEqual([]);
  });

  it("no crea un segundo @theme (el @theme inline relee var() en runtime)", () => {
    expect(css.match(/@theme/g)).toHaveLength(1);
  });

  it("declara color-scheme por tema (light en :root, dark en Noche)", () => {
    expect(rootBlock).toMatch(/color-scheme\s*:\s*light/);
    expect(darkBlock).toMatch(/color-scheme\s*:\s*dark/);
  });

  it("el alto contraste también cubre Noche (§3.3)", () => {
    const hcDark = block(/html\.theme-dark\.theme-high-contrast\s*\{/);
    for (const token of [
      "color-ink-soft",
      "color-ink-muted",
      "color-border",
      "color-border-strong",
    ]) {
      expect(hcDark).toMatch(new RegExp(`--${token}\\s*:\\s*rgb\\(\\s*243\\s+240\\s+234`));
    }
  });
});

describe("acento de texto y foco (DESIGN.md §2.2)", () => {
  const darkBlock = block(/html\.theme-dark\s*\{/);
  const SURFACES = ["color-bg", "color-bg-canvas", "color-bg-panel", "color-bg-soft"];

  /** Hex de un token declarado con un literal dentro de `source`. */
  function hexOf(source: string, token: string): string {
    const m = source.match(new RegExp(`--${token}\\s*:\\s*(#[0-9a-fA-F]{6})`));
    if (!m?.[1]) throw new Error(`token --${token} sin valor hex`);
    return m[1];
  }

  /** Luminancia relativa de WCAG 2.x. */
  function luminance(hex: string): number {
    const [r = 0, g = 0, b = 0] = [1, 3, 5]
      .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(a: string, b: string): number {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  it("en marfil es el azul plano de marca", () => {
    expect(rootBlock).toMatch(/--color-accent-text\s*:\s*var\(--color-blue-flat\)/);
  });

  it("en Noche se aclara, porque el azul plano no lee sobre oscuro", () => {
    expect(darkBlock).toMatch(/--color-accent-text\s*:\s*#a9b9e6/i);
  });

  it("pasa 4,5:1 sobre las superficies de cada tema", () => {
    const lightAccent = hexOf(rootBlock, "color-blue-flat");
    const darkAccent = hexOf(darkBlock, "color-accent-text");
    for (const surface of SURFACES) {
      expect(contrast(lightAccent, hexOf(rootBlock, surface))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(darkAccent, hexOf(darkBlock, surface))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("el error en marfil pasa AA con margen para el tinte del fondo vivo", () => {
    // Sobre el lienzo plano hace falta 4,5:1; donde el fondo vivo tiñe el
    // hilo el contraste cae cerca de un 10 %, así que se pide 5:1 en el plano.
    const error = hexOf(rootBlock, "color-error");
    for (const surface of SURFACES) {
      expect(contrast(error, hexOf(rootBlock, surface))).toBeGreaterThanOrEqual(5);
    }
  });

  it("el anillo de foco global lo usa, en vez del acento de fills", () => {
    const focusRing = block(/(?<![\w.-]):focus-visible\s*\{/);
    expect(focusRing).toMatch(/var\(--color-accent-text\)/);
    expect(focusRing).not.toMatch(/var\(--color-accent\)/);
  });
});

describe("clima del canvas (§3.5) — sincronía MODE_CLIMATE ↔ paleta", () => {
  /**
   * Valor hex de un token de la paleta oficial declarado en `:root`.
   * `MODE_CLIMATE` (modes.ts) duplica estos hex porque el canvas 2D no
   * resuelve `var(--color-*)`; este guard mantiene la paleta como fuente
   * única: si un stop cambia en globals.css, el clima desincronizado falla.
   */
  function paletteHex(token: string): string {
    const m = rootBlock.match(new RegExp(`--color-${token}\\s*:\\s*(#[0-9a-fA-F]{6})`));
    if (!m?.[1]) throw new Error(`token --color-${token} sin valor hex en :root`);
    return m[1].toLowerCase();
  }

  it("cada par del clima usa los stops oficiales (§3.5, columna gradiente)", () => {
    expect(MODE_CLIMATE).toEqual({
      productividad: { a: paletteHex("azul"), b: paletteHex("celeste") },
      estudio: { a: paletteHex("indigo"), b: paletteHex("celeste") },
      bienestar: { a: paletteHex("violeta"), b: paletteHex("lavanda") },
      vida: { a: paletteHex("violaceo"), b: paletteHex("violeta") },
      memoria: { a: paletteHex("celeste"), b: paletteHex("lavanda") },
    });
  });
});

describe("globals.css — clases de elevación con variantes (#640)", () => {
  // Una clase suelta dentro de `@layer utilities` no recibe variantes de
  // Tailwind v4: `sm:shadow-soft` no se generaba. Solo `@utility` las admite.
  it("cada escalón arranca con un filete de 1 px en los dos temas", () => {
    // Blanco sobre marfil da 1,1:1: sin el filete, el campo de escritura y el
    // botón de bajar no tenían canto en claro (Noche ya lo tenía).
    const darkBlock = block(/html\.theme-dark\s*\{/);
    for (const level of ["elev-1", "elev-2", "elev-3"]) {
      const ring = new RegExp(`--${level}\\s*:\\s*0 0 0 1px rgb\\(`);
      expect(rootBlock).toMatch(ring);
      expect(darkBlock).toMatch(ring);
    }
  });

  it("declara la elevación y sus nombres de antes con @utility", () => {
    for (const name of ["elev-1", "elev-2", "elev-3", "shadow-soft", "shadow-lifted"]) {
      expect(css).toMatch(new RegExp(`@utility ${name} \\{`));
      expect(css).not.toMatch(new RegExp(`\\n\\s+\\.${name} \\{`));
    }
  });
});
