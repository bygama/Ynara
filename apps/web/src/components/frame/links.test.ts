import { describe, expect, it } from "vitest";
import { eventHref, ITEM_PARAMS, memoryHref, taskHref } from "./links";

describe("enlaces a un ítem", () => {
  it("arman la ruta de cada pantalla con su parámetro", () => {
    expect(eventHref("e-1")).toBe("/agenda?evento=e-1");
    expect(taskHref("t-1")).toBe("/hoy?pendiente=t-1");
    expect(memoryHref("r-1", "procedural")).toBe("/memoria?recuerdo=r-1&capa=procedural");
  });

  it("escapan lo que no es seguro en una URL", () => {
    expect(memoryHref("clave con espacios/y&más", "procedural")).toBe(
      "/memoria?recuerdo=clave+con+espacios%2Fy%26m%C3%A1s&capa=procedural",
    );
  });

  it("los nombres de los parámetros son los que leen las pantallas", () => {
    expect(ITEM_PARAMS).toEqual({
      event: "evento",
      task: "pendiente",
      memory: "recuerdo",
      layer: "capa",
    });
  });
});
