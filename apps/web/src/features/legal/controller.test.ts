import { describe, expect, it } from "vitest";
import { PRIVACY_CONTROLLER } from "./controller";

describe("responsable de la política de privacidad", () => {
  it("tiene nombre y mail de verdad, no el hueco", () => {
    expect(PRIVACY_CONTROLLER.name).not.toMatch(/PENDIENTE/);
    expect(PRIVACY_CONTROLLER.email).not.toMatch(/PENDIENTE/);
    expect(PRIVACY_CONTROLLER.email).toMatch(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
  });
});
