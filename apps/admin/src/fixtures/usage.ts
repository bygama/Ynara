import { AdminUsageOut, type AdminUsageOutT, type UsageDayRowT } from "@/features/usage/schemas";
import { daysBack, FIXTURE_NOW, mulberry32, seededUuid } from "./seed";

/**
 * Fixture de `GET /v1/admin/usage?days=`. Seis personas (dos Premium) sobre un modelo con
 * precio, más una llamada sin uso informado y un modelo sin precio, para ver en dev los
 * avisos de gasto incompleto. El mes se calcula sobre las mismas filas, como el backend.
 */

const PRICED_MODEL = "claude-sonnet-5-5";
const UNPRICED_MODEL = "org/modelo-de-prueba";
const DAYS_BACK = 90;

function buildRows(now: Date): UsageDayRowT[] {
  const rand = mulberry32(901);
  const days = daysBack(DAYS_BACK, now).reverse();
  return days.flatMap((day, i) =>
    [0, 1, 2, 3, 4, 5].flatMap((person): UsageDayRowT[] => {
      const premium = person < 2;
      if (rand() > (premium ? 0.8 : 0.35)) return [];
      const calls = 2 + Math.floor(rand() * (premium ? 40 : 6));
      const noUsage = i === 2 && premium ? 1 : 0;
      const base = { day, user_id: seededUuid(9200 + person), plan: premium ? "premium" : "free" };
      const row = {
        ...base,
        model: PRICED_MODEL,
        calls: calls + noUsage,
        model_priced: true,
        cost_micros: calls * (9_000 + Math.floor(rand() * 8_000)),
        estimated_calls: noUsage,
        estimated_cost_micros: noUsage * 131_072,
        uncosted_calls: 0,
      } as UsageDayRowT;
      if (i !== 4) return [row];
      return [
        row,
        {
          ...row,
          model: UNPRICED_MODEL,
          calls: 3,
          model_priced: false,
          cost_micros: 0,
          estimated_calls: 0,
          estimated_cost_micros: 0,
          uncosted_calls: 3,
        },
      ];
    }),
  );
}

export function usageFixture(days: number, now: Date = FIXTURE_NOW): AdminUsageOutT {
  const all = buildRows(now);
  const window = daysBack(days, now);
  const today = now.toISOString().slice(0, 10);
  const since = window[0] ?? today;
  const start = `${today.slice(0, 8)}01`;
  const month = all.filter((row) => row.day >= start);
  const sum = (
    key: "cost_micros" | "estimated_calls" | "estimated_cost_micros" | "uncosted_calls",
  ) => month.reduce((acc, row) => acc + row[key], 0);

  return AdminUsageOut.parse({
    days,
    since,
    today,
    monthly_budget_usd: 100,
    month: {
      start,
      cost_micros: sum("cost_micros"),
      estimated_calls: sum("estimated_calls"),
      estimated_cost_micros: sum("estimated_cost_micros"),
      uncosted_calls: sum("uncosted_calls"),
    },
    rows: all.filter((row) => row.day >= since),
  });
}
