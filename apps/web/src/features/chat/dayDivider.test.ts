import { describe, expect, it } from "vitest";
import { dayBreaks, dayLabel } from "./dayDivider";

// Lunes 8 de diciembre de 2025, 10 hs (hora local).
const NOW = new Date(2025, 11, 8, 10);
const at = (month: number, day: number, hour = 12, year = 2025) =>
  new Date(year, month, day, hour).getTime();

describe("dayLabel", () => {
  it("nombra el día como se dice: hoy, ayer, el día de la semana y si no la fecha", () => {
    expect(dayLabel(at(11, 8, 0), NOW)).toBe("Hoy");
    expect(dayLabel(at(11, 7, 23), NOW)).toBe("Ayer");
    expect(dayLabel(at(11, 4), NOW)).toBe("Jueves");
    expect(dayLabel(at(11, 1), NOW)).toBe("1 de diciembre");
    expect(dayLabel(at(10, 20, 12, 2024), NOW)).toBe("20 de noviembre de 2024");
  });
});

describe("dayBreaks", () => {
  it("corta donde cambia el día y arriba si la conversación empezó antes de hoy", () => {
    const breaks = dayBreaks(
      [
        { id: "a", at: at(11, 7, 22) },
        { id: "b", at: at(11, 7, 23) },
        { id: "viejo" },
        { id: "c", at: at(11, 8, 9) },
      ],
      NOW,
    );
    expect([...breaks.keys()]).toEqual(["a", "c"]);
  });

  it("una conversación de hoy no tiene separadores", () => {
    expect(dayBreaks([{ id: "a", at: at(11, 8, 9) }], NOW).size).toBe(0);
  });
});
