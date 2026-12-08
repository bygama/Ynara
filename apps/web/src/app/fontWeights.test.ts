import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * La marca usa dos pesos, 400 y 600 (DESIGN.md §3, skill `ynara-interfaz` §2).
 * Este test estático cuida las dos puntas: que ningún componente pida otro peso
 * y que no se descargue una fuente en un peso que nadie usa.
 */

const appDir = dirname(fileURLToPath(import.meta.url));
const srcDir = join(appDir, "..");

/** Los `.ts`/`.tsx`/`.css` de `src`, sin los tests. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

const OTHER_WEIGHT =
  /\bfont-(thin|extralight|light|medium|bold|extrabold|black)\b|font-weight:\s*(100|200|300|500|700|800|900|bold)\b|fontWeight[=:]\s*["{]?(100|200|300|500|700|800|900)/;

describe("pesos tipográficos", () => {
  it("ningún componente pide un peso que no sea 400 o 600", () => {
    const offenders = sources(srcDir)
      .filter((path) => OTHER_WEIGHT.test(readFileSync(path, "utf8")))
      .map((path) => relative(srcDir, path));
    expect(offenders).toEqual([]);
  });

  it("las fuentes se descargan solo en 400 y 600", () => {
    const fonts = readFileSync(join(appDir, "fonts.ts"), "utf8");
    const weights = [...fonts.matchAll(/weight:\s*\[([^\]]*)\]/g)].flatMap((m) =>
      [...(m[1] ?? "").matchAll(/"(\d+)"/g)].map((w) => w[1]),
    );
    expect(weights.length).toBeGreaterThan(0);
    expect(weights.filter((w) => w !== "400" && w !== "600")).toEqual([]);
  });
});
