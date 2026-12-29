import { describe, expect, it, vi } from "vitest";

vi.mock("./fonts", () => ({ fontBody: { variable: "" }, fontDisplay: { variable: "" } }));
vi.mock("./providers", () => ({ Providers: () => null }));

const { viewport } = await import("./layout");

describe("viewport", () => {
  it("el teclado achica la página, y el color de la barra no sale de acá", () => {
    // Con `themeColor` habría dos `<meta name="theme-color">`: el otro lo pone el pre-paint.
    expect(viewport).toEqual({ interactiveWidget: "resizes-content" });
  });
});
