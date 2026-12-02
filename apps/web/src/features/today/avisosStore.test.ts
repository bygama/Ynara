import { beforeEach, describe, expect, it } from "vitest";
import { useAvisosStore } from "./avisosStore";

beforeEach(() => {
  useAvisosStore.getState().reset();
});

describe("useAvisosStore", () => {
  it("resolve guarda qué pasó con el aviso", () => {
    useAvisosStore.getState().resolve("a", "descartado");
    useAvisosStore.getState().resolve("b", "chat");
    expect(useAvisosStore.getState().resolved.get("a")).toBe("descartado");
    expect(useAvisosStore.getState().resolved.get("b")).toBe("chat");
  });

  it("resolver dos veces el mismo aviso no lo duplica", () => {
    useAvisosStore.getState().resolve("a", "descartado");
    useAvisosStore.getState().resolve("a", "descartado");
    expect(useAvisosStore.getState().resolved.size).toBe(1);
  });

  it("restore devuelve el aviso a los activos", () => {
    useAvisosStore.getState().resolve("a", "descartado");
    useAvisosStore.getState().resolve("b", "descartado");
    useAvisosStore.getState().restore("a");
    expect(useAvisosStore.getState().resolved.has("a")).toBe(false);
    expect(useAvisosStore.getState().resolved.has("b")).toBe(true);
  });

  it("reset limpia todo (lo usa el logout-total)", () => {
    useAvisosStore.getState().resolve("a", "chat");
    useAvisosStore.getState().reset();
    expect(useAvisosStore.getState().resolved.size).toBe(0);
  });
});
