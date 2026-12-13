import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `/memoria/[id]` con el diseño nuevo: la hoja del recuerdo reemplaza al detalle.
 * Lo que importa es adónde manda, y que la `key` de una costumbre (texto de la
 * persona) no quede en la URL final.
 */

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/features/memory/components/MemoryDetailRoute", () => ({
  MemoryDetailRoute: () => null,
}));

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/features");
});

async function visit(id: string, capa?: string) {
  vi.doMock("@/lib/features", () => ({
    FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
  }));
  const { default: Page } = await import("./page");
  return Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ capa }) });
}

describe("/memoria/[id] — diseño nuevo", () => {
  it("un hecho o un momento abren la hoja con su UUID", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    await expect(visit(id, "semantic")).rejects.toThrow(
      `REDIRECT /memoria?recuerdo=${id}&capa=semantic`,
    );
  });

  it("una costumbre va a Memoria sin su `key` en la URL", async () => {
    await expect(visit("foco_horario", "procedural")).rejects.toThrow("REDIRECT /memoria");
    expect(redirect).toHaveBeenLastCalledWith("/memoria");
  });

  it("una capa inválida va a Memoria", async () => {
    await expect(visit("x", "otra")).rejects.toThrow("REDIRECT /memoria");
    expect(redirect).toHaveBeenLastCalledWith("/memoria");
  });
});
