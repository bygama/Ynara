import { Card } from "@/components/ui/Card";
import type { UsageDayRowT } from "../schemas";
import { fmtSpend, type PlanSummary, plural } from "../summary";
import { SpendFigure } from "./SpendFigure";

export const PLAN_LABEL: Record<UsageDayRowT["plan"], string> = {
  free: "Gratuito",
  premium: "Premium",
};

type Props = { plans: PlanSummary[]; days: number };

/** El promedio por persona activa del período, separado por el plan de hoy. */
export function PlanAverages({ plans, days }: Props) {
  return (
    <Card className="flex h-full flex-col gap-4 tabular-nums">
      <header className="flex flex-col gap-1">
        <p className="text-caption text-[var(--color-ink-soft)]">Últimos {days} días</p>
        <h2 className="text-subtitle text-[var(--color-ink-deep)]">Promedio por persona activa</h2>
      </header>
      <dl className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {plans.map(({ plan, people, average, spend }) => (
          <div key={plan} className="flex flex-col gap-1">
            <dt className="text-body-sm text-[var(--color-ink)]">{PLAN_LABEL[plan]}</dt>
            <dd className="text-title text-[var(--color-ink-deep)]">
              {average ? <SpendFigure spend={average} /> : "—"}
            </dd>
            <dd className="text-body-sm text-[var(--color-ink-soft)]">
              {people === 0
                ? "Sin personas activas"
                : `${plural(people, "persona", "personas")}, ${fmtSpend(spend)} en total`}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-body-sm text-[var(--color-ink-soft)]">
        Activa es quien tuvo uso en el período. El plan es el de hoy, no el que tenía cada día.
      </p>
    </Card>
  );
}
