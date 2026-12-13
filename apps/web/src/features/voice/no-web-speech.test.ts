import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Regla dura de la voz (ADR-029, plan del PR 5): solo por `/v1/voice/*`. Nada de
 * la Web Speech API del navegador (reconocimiento ni síntesis), que mandaría el
 * audio a un tercero y hablaría con otra voz. La demo la usaba; la app no.
 */
/** `apps/web/src`, entero: ninguna pantalla de la web le habla a la voz del navegador. */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FORBIDDEN = /SpeechRecognition|speechSynthesis|SpeechSynthesisUtterance|webkitSpeech/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("la voz va solo por el backend", () => {
  it("nada de la web usa la Web Speech API (sin contar los tests)", () => {
    const offenders = sources(SRC).filter((file) => FORBIDDEN.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
