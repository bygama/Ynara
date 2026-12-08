import { describe, expect, it } from "vitest";
import { ModesResponseSchema } from "./modes";

const entry = {
  id: "vida",
  model: "conversacional",
  memory_layers: ["procedural"],
  tools_enabled: [],
  tone: "casual-rioplatense",
};

describe("ModesResponseSchema", () => {
  it("lee auto_mode_enabled", () => {
    const parsed = ModesResponseSchema.parse({ modes: [entry], auto_mode_enabled: true });
    expect(parsed.auto_mode_enabled).toBe(true);
    expect(parsed.modes[0]?.id).toBe("vida");
  });

  it("acepta la respuesta de un backend anterior, sin auto_mode_enabled", () => {
    const parsed = ModesResponseSchema.parse({ modes: [entry] });
    expect(parsed.auto_mode_enabled).toBeUndefined();
  });

  it("rechaza un modo que no existe", () => {
    expect(() => ModesResponseSchema.parse({ modes: [{ ...entry, id: "auto" }] })).toThrow();
  });
});
