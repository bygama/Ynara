import { AUTO_MODE } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { asksForReminder, reminderMode } from "./reminderMode";

describe("reminderMode", () => {
  it("desde cualquier modo va a Productividad, y Automático queda en Automático", () => {
    expect(reminderMode("bienestar")).toBe("productividad");
    expect(reminderMode("memoria")).toBe("productividad");
    expect(reminderMode("productividad")).toBe("productividad");
    expect(reminderMode(AUTO_MODE)).toBe(AUTO_MODE);
  });
});

describe("asksForReminder", () => {
  it.each([
    "Recordame pagar la luz",
    "recordáme: turno",
    "Haceme acordar de llamar",
    "Recordame",
  ])("«%s» pide un recordatorio", (text) => expect(asksForReminder(text)).toBe(true));

  it.each([
    "Recordá que soy celíaco",
    "¿Te acordás de mi viaje?",
    "Hola",
    "recordamelo todo",
  ])("«%s» no", (text) => expect(asksForReminder(text)).toBe(false));
});
