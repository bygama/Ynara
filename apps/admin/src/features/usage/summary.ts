import { fmtInt, fmtPct } from "@/lib/time";
import type { AdminUsageOutT, SpendT, UsageDayRowT } from "./schemas";

/** Cálculos y textos de la pantalla de consumo. Puro: sin React ni reloj. */

const MICROS_PER_USD = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Desde qué porcentaje del presupuesto se avisa. */
const NEAR_PCT = 80;

const EMPTY_SPEND: SpendT = {
  cost_micros: 0,
  estimated_calls: 0,
  estimated_cost_micros: 0,
  uncosted_calls: 0,
};

function sumSpend(items: readonly SpendT[]): SpendT {
  return items.reduce<SpendT>(
    (acc, item) => ({
      cost_micros: acc.cost_micros + item.cost_micros,
      estimated_calls: acc.estimated_calls + item.estimated_calls,
      estimated_cost_micros: acc.estimated_cost_micros + item.estimated_cost_micros,
      uncosted_calls: acc.uncosted_calls + item.uncosted_calls,
    }),
    EMPTY_SPEND,
  );
}

const sumCalls = (rows: readonly UsageDayRowT[]) => rows.reduce((sum, r) => sum + r.calls, 0);

function groupBy(
  rows: readonly UsageDayRowT[],
  key: (row: UsageDayRowT) => string,
): Map<string, UsageDayRowT[]> {
  const groups = new Map<string, UsageDayRowT[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

// ---- Formato ----

const usdFmt = new Intl.NumberFormat("es-AR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const smallUsdFmt = new Intl.NumberFormat("es-AR", { maximumSignificantDigits: 2 });

/**
 * Micro-USD como dólares: dos decimales y, por debajo de un centavo, los que hagan
 * falta para ver dos cifras (`US$0,0041`). Un gasto chico nunca se ve como cero.
 */
export function fmtUsd(micros: number): string {
  const usd = micros / MICROS_PER_USD;
  if (usd > 0 && usd < 0.0001) return "menos de US$0,0001";
  return `US$${usd > 0 && usd < 0.01 ? smallUsdFmt.format(usd) : usdFmt.format(usd)}`;
}

/** ¿Hay llamadas cuyo costo no está en `cost_micros`? */
export function isIncomplete(spend: SpendT): boolean {
  return spend.estimated_calls + spend.uncosted_calls > 0;
}

/** El gasto, dicho como piso (o sin dato) cuando se sabe que falta una parte. */
export function fmtSpend(spend: SpendT): string {
  if (!isIncomplete(spend)) return fmtUsd(spend.cost_micros);
  return spend.cost_micros === 0 ? "sin dato" : `al menos ${fmtUsd(spend.cost_micros)}`;
}

/** Cantidad con su sustantivo en singular o plural. */
export function plural(n: number, one: string, many: string): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** Cuántas llamadas quedaron afuera del gasto, en una frase. */
export function missingCalls(spend: SpendT): string {
  const n = spend.estimated_calls + spend.uncosted_calls;
  return n === 1 ? "Falta el costo de 1 llamada." : `Faltan los costos de ${fmtInt(n)} llamadas.`;
}

/** Qué le falta al gasto, una frase por motivo. Vacío si está completo. */
export function missingNotes(spend: SpendT): string[] {
  const notes: string[] = [];
  if (spend.estimated_calls > 0) {
    notes.push(
      `${plural(spend.estimated_calls, "llamada no informó", "llamadas no informaron")} su uso: ` +
        `no está en el total y sumaría unos ${fmtUsd(spend.estimated_cost_micros)} (estimación alta, la del tope diario).`,
    );
  }
  if (spend.uncosted_calls > 0) {
    notes.push(
      `${plural(spend.uncosted_calls, "llamada no tiene", "llamadas no tienen")} costo guardado ` +
        "(modelo sin precio o uso anterior a que se guardara): no está en el total.",
    );
  }
  return notes;
}

/** `2026-12-07` → `07/12`. Texto a texto: un `Date` lo correría al huso del navegador. */
export function fmtDay(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/** Porcentaje redondeado para abajo: 79,96 % no se lee «80 %» sin su aviso. */
export function fmtBudgetPct(pct: number): string {
  if (pct > 0 && pct < 0.1) return "menos de 0,1%";
  return fmtPct(Math.floor(pct * 10) / 10);
}

// ---- Presupuesto del mes ----

export type BudgetStatus = {
  /** Porcentaje real, sin tope en 100. */
  pct: number;
  level: "ok" | "near" | "over";
  /** Avisos en texto, del más importante al menos. */
  warnings: string[];
};

const budgetLevel = (pct: number): BudgetStatus["level"] =>
  pct >= 100 ? "over" : pct >= NEAR_PCT ? "near" : "ok";

export function budgetStatus(data: Pick<AdminUsageOutT, "month" | "monthly_budget_usd">) {
  const { month } = data;
  const budgetMicros = data.monthly_budget_usd * MICROS_PER_USD;
  const pct = (month.cost_micros * 100) / budgetMicros;
  const level = budgetLevel(pct);
  const warnings: string[] = [];

  const excess = month.cost_micros - budgetMicros;
  if (level === "over") {
    warnings.push(
      excess > 0
        ? `El gasto superó el presupuesto del mes por ${fmtUsd(excess)}.`
        : "El gasto llegó al presupuesto del mes.",
    );
  } else if (level === "near") {
    warnings.push(`El gasto ya llegó al ${NEAR_PCT}% del presupuesto del mes.`);
  }

  // Lo estimado no se suma al gasto, pero puede ser lo que cruza el umbral.
  const pctWithEstimated = ((month.cost_micros + month.estimated_cost_micros) * 100) / budgetMicros;
  if (budgetLevel(pctWithEstimated) !== level) {
    warnings.push(
      `Con las llamadas que no informaron su uso, podría llegar al ${fmtBudgetPct(pctWithEstimated)}.`,
    );
  }
  return { pct, level, warnings } satisfies BudgetStatus;
}

const monthFmt = new Intl.DateTimeFormat("es-AR", { month: "long", timeZone: "UTC" });

/** `2026-06-01` → `junio`. */
export function monthName(day: string): string {
  return monthFmt.format(new Date(`${day}T00:00:00Z`));
}

/** Con menos días que estos, un solo día fuerte dispara la proyección. */
const MIN_DAYS_TO_PROJECT = 5;

/** Cuánto del presupuesto va y a dónde llega el mes si sigue igual. */
export function monthPace(data: Pick<AdminUsageOutT, "month" | "monthly_budget_usd" | "today">) {
  const budgetMicros = data.monthly_budget_usd * MICROS_PER_USD;
  const dayOfMonth = Number(data.today.slice(8, 10));
  const [year = 0, month = 1] = data.today.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const enough = dayOfMonth >= MIN_DAYS_TO_PROJECT && data.month.cost_micros > 0;
  const projectedMicros = enough ? (data.month.cost_micros / dayOfMonth) * daysInMonth : null;
  return {
    pct: (data.month.cost_micros * 100) / budgetMicros,
    projectedMicros,
    projectedPct: projectedMicros === null ? null : (projectedMicros * 100) / budgetMicros,
  };
}

// ---- Período elegido ----

export type DaySpend = SpendT & { day: string };
export type PlanSummary = {
  plan: UsageDayRowT["plan"];
  people: number;
  spend: SpendT;
  /** El gasto por persona activa (el piso, si falta una parte); `null` sin personas. */
  average: SpendT | null;
};
export type PersonSummary = {
  userId: string;
  plan: UsageDayRowT["plan"];
  spend: SpendT;
  calls: number;
  lastDay: string;
};
export type ModelSummary = { model: string; priced: boolean; spend: SpendT; calls: number };

/** Todos los días de `since` a `today` (inclusive), también los que no tuvieron uso. */
function daysBetween(since: string, today: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${today}T00:00:00Z`);
  for (let t = Date.parse(`${since}T00:00:00Z`); t <= end; t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const bySpend = (a: { spend: SpendT; calls: number }, b: { spend: SpendT; calls: number }) =>
  b.spend.cost_micros - a.spend.cost_micros || b.calls - a.calls;

/** Del día más nuevo al más viejo. */
export function spendByDay({ since, today, rows }: AdminUsageOutT): DaySpend[] {
  const groups = groupBy(rows, (r) => r.day);
  return daysBetween(since, today)
    .map((day) => ({ day, ...sumSpend(groups.get(day) ?? []) }))
    .reverse();
}

/** Las personas con uso en el período, de mayor a menor gasto. */
export function spendByPerson(rows: readonly UsageDayRowT[]): PersonSummary[] {
  return [...groupBy(rows, (r) => r.user_id)]
    .map(([userId, own]) => ({
      userId,
      plan: own.some((r) => r.plan === "premium") ? ("premium" as const) : ("free" as const),
      spend: sumSpend(own),
      calls: sumCalls(own),
      lastDay: own.reduce((last, r) => (r.day > last ? r.day : last), ""),
    }))
    .sort(bySpend);
}

/** El promedio por persona activa de cada plan. */
export function spendByPlan(people: readonly PersonSummary[]): PlanSummary[] {
  return (["free", "premium"] as const).map((plan) => {
    const own = people.filter((p) => p.plan === plan);
    const spend = sumSpend(own.map((p) => p.spend));
    return {
      plan,
      people: own.length,
      spend,
      average: own.length === 0 ? null : { ...spend, cost_micros: spend.cost_micros / own.length },
    };
  });
}

export function spendByModel(rows: readonly UsageDayRowT[]): ModelSummary[] {
  return [...groupBy(rows, (r) => r.model)]
    .map(([model, own]) => ({
      model,
      priced: own.every((r) => r.model_priced),
      spend: sumSpend(own),
      calls: sumCalls(own),
    }))
    .sort(bySpend);
}

/** El gasto de todo el período. */
export function periodSpend(rows: readonly UsageDayRowT[]): SpendT {
  return sumSpend(rows);
}
