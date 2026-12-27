import { describe, expect, it } from "vitest";
import type { AdminUsageOutT, SpendT, UsageDayRowT } from "./schemas";
import {
  budgetStatus,
  fmtBudgetPct,
  fmtDay,
  fmtSpend,
  fmtUsd,
  missingNotes,
  spendByDay,
  spendByModel,
  spendByPerson,
  spendByPlan,
} from "./summary";

const USD = 1_000_000;
const ANA = "aaaaaaaa-1111-4111-8111-111111111111";
const BETO = "bbbbbbbb-1111-4111-8111-111111111111";
const CARO = "cccccccc-1111-4111-8111-111111111111";

const spend = (over: Partial<SpendT> = {}): SpendT => ({
  cost_micros: 0,
  estimated_calls: 0,
  estimated_cost_micros: 0,
  uncosted_calls: 0,
  ...over,
});

const row = (over: Partial<UsageDayRowT> = {}): UsageDayRowT => ({
  ...spend({ cost_micros: 1000 }),
  day: "2026-12-10",
  user_id: ANA,
  model: "claude-sonnet-5-5",
  calls: 1,
  model_priced: true,
  plan: "free",
  ...over,
});

const month = (over: Partial<SpendT>) => ({
  monthly_budget_usd: 100,
  month: { start: "2026-12-01", ...spend(over) },
});

describe("fmtUsd", () => {
  it("no redondea un gasto chico a un décimo ni a cero", () => {
    expect(fmtUsd(0.07 * USD)).toBe("US$0,07");
    expect(fmtUsd(0.004 * USD)).toBe("US$0,004");
    expect(fmtUsd(4123)).toBe("US$0,0041");
    expect(fmtUsd(3)).toBe("menos de US$0,0001");
  });

  it("usa dos decimales desde un centavo, y el cero es cero", () => {
    expect(fmtUsd(0)).toBe("US$0,00");
    expect(fmtUsd(9_990)).toBe("US$0,01");
    expect(fmtUsd(1.5 * USD)).toBe("US$1,50");
    expect(fmtUsd(1234.5 * USD)).toBe("US$1.234,50");
  });
});

describe("gasto incompleto", () => {
  it("nunca se lee como un total", () => {
    expect(fmtSpend(spend({ cost_micros: USD }))).toBe("US$1,00");
    expect(fmtSpend(spend({ cost_micros: USD, uncosted_calls: 1 }))).toBe("al menos US$1,00");
    expect(fmtSpend(spend({ cost_micros: USD, estimated_calls: 1 }))).toBe("al menos US$1,00");
    expect(fmtSpend(spend({ uncosted_calls: 1 }))).toBe("sin dato");
  });

  it("explica cada motivo, y no dice nada si está completo", () => {
    expect(missingNotes(spend({ cost_micros: USD }))).toEqual([]);
    const notes = missingNotes(
      spend({ estimated_calls: 1, estimated_cost_micros: 131_072, uncosted_calls: 3 }),
    );
    expect(notes[0]).toContain("1 llamada no informó su uso");
    expect(notes[0]).toContain("US$0,13");
    expect(notes[1]).toContain("3 llamadas no tienen costo guardado");
  });
});

describe("budgetStatus", () => {
  it("no avisa por debajo de 80%", () => {
    const status = budgetStatus(month({ cost_micros: 79.99 * USD }));
    expect(status).toMatchObject({ level: "ok", warnings: [] });
    // El porcentaje se redondea para abajo: no dice 80% sin el aviso.
    expect(fmtBudgetPct(status.pct)).toBe("79,9%");
  });

  it("avisa desde 80%", () => {
    const status = budgetStatus(month({ cost_micros: 80 * USD }));
    expect(status.level).toBe("near");
    expect(status.warnings).toEqual(["El gasto ya llegó al 80% del presupuesto del mes."]);
  });

  it("avisa al llegar a 100% y dice por cuánto lo superó", () => {
    expect(budgetStatus(month({ cost_micros: 100 * USD }))).toMatchObject({
      level: "over",
      warnings: ["El gasto llegó al presupuesto del mes."],
    });
    const over = budgetStatus(month({ cost_micros: 112.5 * USD }));
    expect(over.pct).toBeCloseTo(112.5);
    expect(over.warnings).toEqual(["El gasto superó el presupuesto del mes por US$12,50."]);
  });

  it("avisa si lo estimado aparte es lo que cruza el umbral", () => {
    const status = budgetStatus(
      month({ cost_micros: 75 * USD, estimated_calls: 40, estimated_cost_micros: 6 * USD }),
    );
    expect(status.level).toBe("ok");
    expect(status.warnings).toEqual([
      "Con las llamadas que no informaron su uso, podría llegar al 81,0%.",
    ]);
  });

  it("un gasto mínimo no se lee como 0%", () => {
    expect(fmtBudgetPct(0.02)).toBe("menos de 0,1%");
    expect(fmtBudgetPct(0)).toBe("0,0%");
  });
});

describe("agrupados del período", () => {
  const rows = [
    row({ day: "2026-12-10", user_id: ANA, cost_micros: 300, calls: 2 }),
    row({ day: "2026-12-08", user_id: ANA, cost_micros: 100, calls: 1 }),
    row({ day: "2026-12-09", user_id: BETO, cost_micros: 200, calls: 4 }),
    row({ day: "2026-12-08", user_id: CARO, cost_micros: 5000, calls: 9, plan: "premium" }),
    row({
      ...spend({ uncosted_calls: 3 }),
      day: "2026-12-08",
      user_id: BETO,
      model: "org/a",
      model_priced: false,
      calls: 3,
    }),
  ];

  it("por persona: ordena por gasto y guarda el último día", () => {
    expect(
      spendByPerson(rows).map((p) => [p.userId, p.spend.cost_micros, p.calls, p.lastDay]),
    ).toEqual([
      [CARO, 5000, 9, "2026-12-08"],
      [ANA, 400, 3, "2026-12-10"],
      [BETO, 200, 7, "2026-12-09"],
    ]);
  });

  it("por plan: promedia entre las personas, no entre las filas", () => {
    const [free, premium] = spendByPlan(spendByPerson(rows));
    expect(free).toMatchObject({ plan: "free", people: 2, average: { cost_micros: 300 } });
    expect(premium).toMatchObject({ plan: "premium", people: 1, average: { cost_micros: 5000 } });
    // A una persona gratuita le falta costo: el promedio es un piso.
    expect(free?.average && fmtSpend(free.average)).toMatch(/^al menos /);
  });

  it("por plan: sin personas no hay promedio", () => {
    expect(spendByPlan([]).map((p) => [p.people, p.average])).toEqual([
      [0, null],
      [0, null],
    ]);
  });

  it("por modelo: marca el que no tiene precio", () => {
    expect(spendByModel(rows).map((m) => [m.model, m.priced, m.calls])).toEqual([
      ["claude-sonnet-5-5", true, 16],
      ["org/a", false, 3],
    ]);
  });

  it("por día: completa los días sin uso, también al cruzar de mes", () => {
    const data = {
      days: 4,
      since: "2026-11-29",
      today: "2026-12-02",
      rows: [row({ day: "2026-12-01", cost_micros: 7 })],
    } as AdminUsageOutT;
    expect(spendByDay(data).map((d) => [fmtDay(d.day), d.cost_micros])).toEqual([
      ["02/12", 0],
      ["01/12", 7],
      ["30/11", 0],
      ["29/11", 0],
    ]);
  });
});
