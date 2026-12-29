import { describe, expect, it } from "vitest";
import { deletesAfter, habitPresence, momentDay } from "./present";

const NOW = new Date(2026, 11, 29, 12, 0);

describe("cuándo", () => {
  it("el día de un momento, con el año solo si es otro", () => {
    expect(momentDay({ date: new Date(2026, 11, 27, 21, 10).toISOString() }, NOW)).toBe(
      "Domingo 27 de diciembre",
    );
    expect(momentDay({ date: new Date(2025, 11, 27, 21, 10).toISOString() }, NOW)).toBe(
      "Sábado 27 de diciembre de 2025",
    );
  });

  it("lo que se borra se cuenta desde que se guardó", () => {
    const item = { created_at: new Date(2026, 11, 20).toISOString(), retention_days: 30 };
    expect(deletesAfter(item, NOW)).toBe("Se borra solo después del 19 de enero de 2027.");
  });
});

describe("habitPresence", () => {
  it("baja con la confianza y avisa cuando está por olvidarse", () => {
    expect(habitPresence({ confidence: 1, stale: false })).toEqual({
      level: 5,
      text: "La tengo bien presente.",
    });
    expect(habitPresence({ confidence: 0.5, stale: false }).text).toMatch(/menos presente/);
    const fading = habitPresence({ confidence: 0.12, stale: true });
    expect(fading.level).toBe(1);
    expect(fading.text).toMatch(/la olvido sola/);
  });
});
