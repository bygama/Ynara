import { expect, it, vi } from "vitest";

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));

const { SHORTCUT_GROUPS } = await import("./shortcuts");

it("sin barra lateral, la hoja no ofrece ocultarla", () => {
  const actions = SHORTCUT_GROUPS.flatMap((g) => g.shortcuts.map((s) => s.action));
  expect(actions).toContain("Buscar");
  expect(actions).not.toContain("Mostrar u ocultar la barra lateral");
});
