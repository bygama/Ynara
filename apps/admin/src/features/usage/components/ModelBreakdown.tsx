import { Card } from "@/components/ui/Card";
import type { SpendT } from "../schemas";
import { fmtSpend, type ModelSummary, plural } from "../summary";
import { SpendBar } from "./SpendBar";

type Props = { models: ModelSummary[]; total: SpendT };

/** El gasto del período por modelo, con la parte que representa del total. */
export function ModelBreakdown({ models, total }: Props) {
  return (
    <Card className="flex flex-col gap-4 tabular-nums">
      <h2 className="text-subtitle text-[var(--color-ink-deep)]">Gasto por modelo</h2>
      <ul className="flex flex-col gap-4">
        {models.map(({ model, priced, spend, calls }) => (
          <li key={model} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-body-sm">
              <span className="min-w-0 break-all text-[var(--color-ink)]">{model}</span>
              <span className="text-[var(--color-ink-deep)]">
                {fmtSpend(spend)}
                <span className="text-[var(--color-ink-soft)]">
                  {" "}
                  en {plural(calls, "llamada", "llamadas")}
                </span>
              </span>
            </div>
            <SpendBar pct={(spend.cost_micros * 100) / Math.max(1, total.cost_micros)} />
            {priced ? null : (
              <p className="text-body-sm text-[var(--color-ink-soft)]">
                Sin precio cargado: su gasto no se conoce.
              </p>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
