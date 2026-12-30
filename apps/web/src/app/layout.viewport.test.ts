import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./fonts", () => ({ fontBody: { variable: "" }, fontDisplay: { variable: "" } }));
vi.mock("./providers", () => ({ Providers: () => null }));

async function load(newDesign: boolean) {
  vi.resetModules();
  vi.doMock("@/lib/features", () => ({ FEATURES: { newDesign } }));
  return (await import("./layout")).viewport;
}
afterEach(() => vi.doUnmock("@/lib/features"));

describe("viewport", () => {
  it("diseño nuevo: el teclado achica la página, y el color de la barra no sale de acá", async () => {
    // Con `themeColor` habría dos `<meta name="theme-color">`: el otro lo pone el pre-paint.
    expect(await load(true)).toEqual({ interactiveWidget: "resizes-content" });
  });

  it("el de siempre queda como estaba: el color fijo y el teclado por encima", async () => {
    expect(await load(false)).toEqual({ themeColor: "#242c3f" });
  });
});
