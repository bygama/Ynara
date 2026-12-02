import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard del acento de texto (DESIGN.md §2.2). El azul plano de marca lee sobre
 * marfil, pero sobre Noche queda cerca de 2:1. Por eso el texto en acento y
 * todo contorno de foco usan `--color-accent-text`, que en Noche se aclara.
 * `--color-accent` y `--color-blue-flat` quedan para fills.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["app", "components", "features"] as const;

const RULES: readonly { reason: string; pattern: RegExp }[] = [
  {
    reason: "texto en azul plano",
    pattern: /\btext-\[var\(--color-(?:accent|blue-flat|azul)\)\]/,
  },
  {
    reason: "texto en azul plano (style)",
    pattern: /\bcolor:\s*[`"']var\(--color-(?:accent|blue-flat|azul)\)/,
  },
  {
    reason: "contorno de foco con otro color",
    pattern: /focus-visible:outline-\[var\(--(?!color-accent-text\))[\w-]+\)\]/,
  },
  {
    reason: "contorno de foco con otro color",
    pattern: /outlineColor:\s*[`"']var\(--(?!color-accent-text\))/,
  },
];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(path);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      yield path;
    }
  }
}

describe("guard del acento de texto (§2.2)", () => {
  it("el texto en acento y los contornos de foco usan --color-accent-text", () => {
    const hits: string[] = [];
    for (const scanDir of SCAN_DIRS) {
      for (const file of walk(join(SRC_DIR, scanDir))) {
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, i) => {
          for (const { reason, pattern } of RULES) {
            if (pattern.test(line)) {
              hits.push(`${relative(SRC_DIR, file)}:${i + 1} (${reason})`);
            }
          }
        });
      }
    }
    expect(hits).toEqual([]);
  });
});
