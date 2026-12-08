import { describe, expect, it } from "vitest";
import { isAutoModeEnabled } from "./index";

describe("isAutoModeEnabled", () => {
  it("sigue a auto_mode_enabled del catálogo", () => {
    expect(isAutoModeEnabled({ modes: [], auto_mode_enabled: true })).toBe(true);
    expect(isAutoModeEnabled({ modes: [], auto_mode_enabled: false })).toBe(false);
  });

  it("toma como apagado un backend anterior, sin el campo", () => {
    expect(isAutoModeEnabled({ modes: [] })).toBe(false);
  });
});
