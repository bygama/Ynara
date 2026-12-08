import { describe, expect, it } from "vitest";
import { normalizeQuote, QUOTE_MAX_LENGTH, quoteSummary, splitQuote, withQuote } from "./quote";

describe("quote", () => {
  it("una cita colapsa los espacios y saltos en una línea", () => {
    expect(normalizeQuote("  el café\n\n  con   Carla ")).toBe("el café con Carla");
  });

  it("no se cita algo muy corto ni algo muy largo", () => {
    expect(normalizeQuote("ab")).toBeNull();
    expect(normalizeQuote("a".repeat(QUOTE_MAX_LENGTH + 1))).toBeNull();
  });

  it("sale como cita de markdown antes de la pregunta y se separa al mostrarla", () => {
    const sent = withQuote("el café con Carla", "¿a qué hora?");
    expect(sent).toBe("> el café con Carla\n\n¿a qué hora?");
    expect(splitQuote(sent)).toEqual({ quote: "el café con Carla", body: "¿a qué hora?" });
  });

  it("un mensaje sin cita queda como está", () => {
    expect(withQuote(null, "hola")).toBe("hola");
    expect(splitQuote("> sin línea en blanco")).toEqual({
      quote: null,
      body: "> sin línea en blanco",
    });
  });

  it("el resumen corta en 60 caracteres con «…»", () => {
    expect(quoteSummary("corta")).toBe("corta");
    const summary = quoteSummary("x".repeat(80));
    expect(summary).toHaveLength(60);
    expect(summary.endsWith("…")).toBe(true);
  });
});
