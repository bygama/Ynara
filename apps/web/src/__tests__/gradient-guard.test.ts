import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard de gradientes (DESIGN.md v6, §2.5). El gradiente es de la marca y vive
 * en una lista cerrada de lugares: el fondo vivo, el logo y el orbe de la app de
 * siempre, y las superficies de marca del diseño nuevo, que son clases de
 * `styles/kit.css` (superficie de marca, la carta de adelante de la pila, las de
 * atrás del abanico, el chip principal del rincón, la insignia y el marcador del
 * riel, el filete de la paleta, el halo del diamante, el velo, el recorte del
 * rincón, el relleno de marca chico y el Noche profundo de Memoria). Fuera de esa lista todo color es plano: una pantalla que quiere una
 * superficie de marca usa `BrandSurface` o `.y-brand-surface`, no escribe su
 * propio gradiente.
 *
 * Es la red grep-based que pide el plan v4 (§16 #3), como test de Vitest para
 * que corra en la CI de frontend en cada PR.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["components", "features"] as const;

/** Clases/campos del lenguaje v3 que no deben reaparecer, cualquier gradiente CSS
 *  inline (`style`/`background`) y los tokens de gradiente del diseño nuevo usados
 *  a mano (`var(--grad-…)`): la superficie de marca sale de su clase. */
const FORBIDDEN =
  /bg-mode-|bg-gradient-|text-gradient-|gradientClass|(?:linear|radial|conic)-gradient\(|var\(--grad-/;

/** Únicos componentes donde el gradiente es legítimo en TSX: el fondo vivo, el
 *  logo (YnaraMark + YnaraWordmark, que compone el símbolo del logo) y el glow
 *  ambiental del orbe. */
const ALLOWLIST = new Set([
  "LivingField.tsx",
  "YnaraMark.tsx",
  "YnaraWordmark.tsx",
  "YnaraOrb.tsx",
]);

/**
 * La lista cerrada de reglas de `styles/kit.css` que pintan un gradiente
 * (`background` con `gradient(` o `var(--grad-…)`). Sumar una es una decisión de
 * diseño: va con su porqué en DESIGN.md, no se agrega para que el test pase.
 */
const KIT_GRADIENT_RULES = new Set([
  ".y-fade-floor",
  ".y-diamond-halo",
  ".y-surface-noche",
  "html.theme-dark .y-surface-noche",
  ".y-brand-fill",
  ".y-panel:has(.y-panel-noche)",
  "html.theme-dark .y-panel:has(.y-panel-noche)",
  ".y-brand-surface",
  ".y-scard-brand",
  ".y-fcard.is-back",
  '.y-cchip.is-primary, .y-cchip[aria-pressed="true"]',
  ".y-palette-in::before",
  ".y-glint",
  ".y-badge",
  ".y-rail-ind",
  '.y-rail-me[aria-current="page"]',
  ".y-corner::before, .y-corner::after",
  "html.theme-dark .y-poster",
]);

/**
 * `app/**`: `globals.css` define los tokens y conserva las utilities del
 * sandbox de siempre (`/test-ds`), que pintan los gradientes azules. Nada más.
 */
const APP_GRADIENT_RULES: Record<string, ReadonlySet<string>> = {
  "app/globals.css": new Set([
    ".bg-gradient-blue-base",
    ".bg-gradient-blue-relief",
    ".text-gradient-blue-base",
  ]),
};

/** Las hojas de estilo propias que no son de tokens ni del kit: sin gradientes. */
const PLAIN_CSS = ["styles/motion.css"];

function* walk(dir: string, pattern: RegExp): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(path, pattern);
    } else if (pattern.test(entry.name)) {
      yield path;
    }
  }
}

/** Las reglas más internas de un CSS (`selector { declaraciones }`), sin comentarios. */
function innerRules(css: string): { selector: string; body: string }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: (m[1] ?? "").replace(/\s+/g, " ").trim(),
    body: m[2] ?? "",
  }));
}

/** ¿La regla pinta un gradiente de fondo? (Las máscaras en degradé no cuentan.) */
function paintsGradient(body: string): boolean {
  return body
    .split(";")
    .some(
      (decl) =>
        /^\s*background(?:-image)?\s*:/.test(decl) &&
        /(?:linear|radial|conic)-gradient\(|var\(--grad-/.test(decl),
    );
}

describe("guard de gradientes (§2.5)", () => {
  it("ningún componente o feature escribe un gradiente propio en TS/TSX", () => {
    const hits: string[] = [];
    for (const scanDir of SCAN_DIRS) {
      for (const file of walk(join(SRC_DIR, scanDir), /\.(ts|tsx)$/)) {
        if (ALLOWLIST.has(file.split(sep).at(-1) ?? "")) continue;
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, i) => {
          if (FORBIDDEN.test(line)) {
            hits.push(`${relative(SRC_DIR, file)}:${i + 1} → ${line.trim()}`);
          }
        });
      }
    }
    expect(hits).toEqual([]);
  });

  it("las hojas de estilo de componentes, features y app no pintan gradientes fuera de lo declarado", () => {
    const hits: string[] = [];
    for (const scanDir of SCAN_DIRS) {
      for (const file of walk(join(SRC_DIR, scanDir), /\.css$/)) {
        for (const rule of innerRules(readFileSync(file, "utf8"))) {
          if (paintsGradient(rule.body)) hits.push(`${relative(SRC_DIR, file)} → ${rule.selector}`);
        }
      }
    }
    for (const file of walk(join(SRC_DIR, "app"), /\.css$/)) {
      const name = relative(SRC_DIR, file).split(sep).join("/");
      const allowed = APP_GRADIENT_RULES[name] ?? new Set<string>();
      for (const rule of innerRules(readFileSync(file, "utf8"))) {
        if (paintsGradient(rule.body) && !allowed.has(rule.selector)) {
          hits.push(`${name} → ${rule.selector}`);
        }
      }
    }
    for (const file of PLAIN_CSS) {
      for (const rule of innerRules(readFileSync(join(SRC_DIR, file), "utf8"))) {
        if (paintsGradient(rule.body)) hits.push(`${file} → ${rule.selector}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("en el kit, el gradiente queda en la lista cerrada de superficies de marca", () => {
    const css = readFileSync(join(SRC_DIR, "styles/kit.css"), "utf8");
    const painting = innerRules(css).filter((r) => paintsGradient(r.body));
    const outside = painting.map((r) => r.selector).filter((s) => !KIT_GRADIENT_RULES.has(s));
    expect(outside).toEqual([]);
    // La lista no guarda reglas que ya no existen.
    const present = new Set(painting.map((r) => r.selector));
    expect([...KIT_GRADIENT_RULES].filter((s) => !present.has(s))).toEqual([]);
  });
});
