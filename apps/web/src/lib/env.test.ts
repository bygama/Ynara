import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function newDesignWith(value: string | undefined) {
  if (value !== undefined) vi.stubEnv("NEXT_PUBLIC_NEW_DESIGN", value);
  return (await import("./env")).env.NEXT_PUBLIC_NEW_DESIGN;
}

describe("NEXT_PUBLIC_NEW_DESIGN", () => {
  it("sin la variable el diseño nuevo queda apagado", async () => {
    expect(await newDesignWith(undefined)).toBe(false);
  });

  it("vacía cuenta como apagada y no rompe el parse", async () => {
    expect(await newDesignWith("")).toBe(false);
  });

  it("«true» lo prende", async () => {
    expect(await newDesignWith("true")).toBe(true);
  });
});
