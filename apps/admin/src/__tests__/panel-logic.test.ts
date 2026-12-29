import { describe, expect, it } from "vitest";
import { recentWeeks } from "@/components/charts/WeekMap";
import { isNavItemActive, NAV_ITEMS } from "@/components/shell/nav-items";
import { monthPace } from "@/features/usage/summary";
import { AdminPeopleOut } from "@/features/users/people";
import { peopleFixture, usersFixture } from "@/fixtures/users";
import { compareCopy } from "@/lib/compare";
import { loginPath, safeNext } from "@/lib/loginReturn";

describe("volver a la pantalla después del login", () => {
  it("guarda la ruta y no lleva nunca a otro sitio", () => {
    expect(loginPath("/personas")).toBe("/login?next=%2Fpersonas");
    expect(loginPath("/")).toBe("/login");
    for (const bad of ["https://otro.example", "//otro.example", "/\\otro.example", "/login", ""]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext("/gasto")).toBe("/gasto");
  });
});

describe("comparación con el período anterior", () => {
  it("dice la cantidad de antes, no un +100% que no significa nada", () => {
    expect(compareCopy({ pct: 100, direction: "up", previous: 0 }, "90d")).toBe(
      "Los 90 días de antes, 0.",
    );
    expect(compareCopy({ pct: 100, direction: "up" }, "90d")).toBe("");
  });
});

describe("mapa de semanas", () => {
  it("siempre incluye el último día y no pasa de 26 semanas", () => {
    const { heatmap } = usersFixture("7d");
    const weeks = recentWeeks(heatmap);
    expect(weeks.at(-1)?.at(-1)?.date).toBe(heatmap.at(-1)?.date);
    expect(weeks.length).toBeLessThanOrEqual(26);
    expect(weeks.length).toBeGreaterThanOrEqual(12);
  });
});

describe("proyección del mes", () => {
  const usage = (today: string) => ({
    today,
    monthly_budget_usd: 100,
    month: {
      start: "2026-06-01",
      cost_micros: 10_000_000,
      estimated_calls: 0,
      estimated_cost_micros: 0,
      uncosted_calls: 0,
    },
  });
  it("espera cinco días antes de proyectar", () => {
    expect(monthPace(usage("2026-06-04")).projectedMicros).toBeNull();
    expect(monthPace(usage("2026-06-15")).projectedMicros).toBe(20_000_000);
  });
});

describe("lista de personas", () => {
  it("rechaza un mail sin tapar", () => {
    const page = peopleFixture(1, 0);
    const [person] = page.items;
    expect(() => AdminPeopleOut.parse(page)).not.toThrow();
    expect(() =>
      AdminPeopleOut.parse({ ...page, items: [{ ...person, email_masked: "sofia@gmail.com" }] }),
    ).toThrow();
  });
});

it("el menú marca la sección también en sus pestañas", () => {
  const active = (path: string) =>
    NAV_ITEMS.filter((item) => isNavItemActive(path, item.href)).map((item) => item.href);
  expect(active("/")).toEqual(["/"]);
  expect(active("/personas/modos")).toEqual(["/personas"]);
  expect(active("/sistema/registro")).toEqual(["/sistema"]);
});
