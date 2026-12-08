import { describe, expect, it } from "vitest";
import { closeOpenMarkdown } from "./closeOpenMarkdown";

/** Markdown que todavía llega nunca se dibuja a medias; lo cerrado queda como está. */

describe("closeOpenMarkdown — lo que quedó abierto al final", () => {
  it.each([
    ["Quedan **47 tareas", "Quedan **47 tareas**"],
    ["Quedan *pocas", "Quedan *pocas*"],
    ["el campo `fecha", "el campo `fecha`"],
    ["un _matiz", "un _matiz_"],
  ])("cierra una marca abierta: %s", (input, output) => {
    expect(closeOpenMarkdown(input)).toBe(output);
  });

  it.each([
    ["Quedan **", "Quedan "],
    ["Quedan *", "Quedan "],
    ["el campo `", "el campo "],
  ])("retiene una marca que todavía no abrió nada: %s", (input, output) => {
    expect(closeOpenMarkdown(input)).toBe(output);
  });

  it("deja el markdown cerrado como está", () => {
    for (const text of [
      "Quedan **47 tareas.** en *casa*.",
      "el campo `fecha` y `hora`",
      "snake_case sigue",
    ])
      expect(closeOpenMarkdown(text)).toBe(text);
  });

  it("una viñeta y una multiplicación no son énfasis", () => {
    expect(closeOpenMarkdown("* Lunes\n* Martes")).toBe("* Lunes\n* Martes");
    expect(closeOpenMarkdown("2 * 3 vasos")).toBe("2 * 3 vasos");
  });

  it("dibuja un enlace abierto como sus palabras", () => {
    expect(closeOpenMarkdown("ver [la guía](https://ynara.app/gu")).toBe("ver la guía");
    expect(closeOpenMarkdown("ver [la guía")).toBe("ver la guía");
  });

  it("cierra un bloque de código abierto; retiene una línea de cierre a medio escribir", () => {
    expect(closeOpenMarkdown("```\nconst a = 1")).toBe("```\nconst a = 1\n```");
    expect(closeOpenMarkdown("```js\nconst a = 1;\n``")).toBe("```js\nconst a = 1;\n```");
    expect(closeOpenMarkdown("~~~\na")).toBe("~~~\na\n~~~");
  });

  it.each([
    ["Tres pasos:\n-", "Tres pasos:"],
    ["- uno\n-", "- uno"],
    ["1. uno\n2.", "1. uno"],
    ["Título\n===", "Título"],
    ["Antes\n#", "Antes"],
    ["- **", ""],
  ])("retiene una línea que es solo una marca: «%s»", (input, output) => {
    expect(closeOpenMarkdown(input)).toBe(output);
  });

  it("un `código` abierto guarda lo que tiene como código: sin cierre de énfasis suelto", () => {
    expect(closeOpenMarkdown("Hay `code **x")).toBe("Hay `code **x`");
  });
});
