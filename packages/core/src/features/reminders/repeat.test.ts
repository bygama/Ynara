import { describe, expect, it } from "vitest";
import { repeatLabel, repeatUntil } from "./repeat";

describe("repeatLabel", () => {
  it.each([
    ["RRULE:FREQ=DAILY", "todos los días"],
    ["RRULE:FREQ=DAILY;UNTIL=20270101", "todos los días"],
    ["RRULE:FREQ=DAILY;INTERVAL=3", "cada 3 días"],
    ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "de lunes a viernes"],
    ["RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", "de lunes a viernes"],
    ["RRULE:FREQ=WEEKLY;BYDAY=SU,SA", "los fines de semana"],
    ["RRULE:FREQ=WEEKLY;BYDAY=WE,MO,SA", "los lunes, miércoles y sábados"],
    ["RRULE:FREQ=WEEKLY", "todas las semanas"],
    ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", "cada 2 semanas"],
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=5", "el 5 de cada mes"],
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=-1", "el último día del mes"],
    ["RRULE:FREQ=MONTHLY;BYDAY=1MO", "una vez por mes"],
    ["RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15", "se repite"],
    ["RRULE:FREQ=MONTHLY;BYDAY=MO", "se repite"],
    ["RRULE:FREQ=MONTHLY;BYDAY=1MO,3MO", "se repite"],
    ["RRULE:FREQ=YEARLY", "una vez por año"],
    ["RRULE:FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=5", "una vez por año"],
    ["RRULE:FREQ=YEARLY;BYMONTH=1,7", "se repite"],
    ["RRULE:FREQ=YEARLY;BYMONTHDAY=5", "se repite"],
    ["cualquier cosa", "se repite"],
  ])("%s → %s", (rule, label) => {
    expect(repeatLabel(rule)).toBe(label);
  });
});

describe("repeatUntil", () => {
  it("una fecha sola incluye el día entero; con hora, ese instante; sin UNTIL, nada", () => {
    expect(repeatUntil("RRULE:FREQ=DAILY;UNTIL=20261227")).toEqual(
      new Date(2026, 11, 27, 23, 59, 59),
    );
    expect(repeatUntil("RRULE:FREQ=DAILY;UNTIL=20261227T120000Z")).toEqual(
      new Date("2026-12-27T12:00:00Z"),
    );
    expect(repeatUntil("RRULE:FREQ=DAILY")).toBeNull();
  });
});
