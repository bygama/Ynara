import { describe, expect, it } from "vitest";
import { FEATURES } from "./features";

describe("FEATURES (mobile)", () => {
  // Prender uno de estos sin su flujo real vuelve a mostrar una maqueta en la
  // bienvenida. Cuando el flujo exista, se cambia acá junto con el flag.
  it("el ingreso con Google o Apple va apagado: mobile no tiene ese flujo", () => {
    expect(FEATURES.oauth).toBe(false);
  });

  it("recuperar la contraseña va apagado: la pantalla no manda nada", () => {
    expect(FEATURES.passwordRecovery).toBe(false);
  });
});
