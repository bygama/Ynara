import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/cn";
import type { AdminUsageOutT } from "../schemas";
import { budgetStatus, fmtBudgetPct, fmtDay, fmtUsd, missingNotes } from "../summary";
import { SpendBar } from "./SpendBar";
import { SpendFigure } from "./SpendFigure";

type Props = { data: AdminUsageOutT };

/**
 * El gasto del mes calendario contra el presupuesto. No depende del selector de días.
 * Los avisos (desde 80% y al llegar al presupuesto) van en texto; el color acompaña.
 */
export function MonthBudget({ data }: Props) {
  const { month } = data;
  const { pct, level, warnings } = budgetStatus(data);
  const notes = missingNotes(month);

  return (
    <Card className="flex flex-col gap-4 tabular-nums">
      <header className="flex flex-col gap-1">
        <p className="text-caption text-[var(--color-ink-soft)]">
          Este mes, del {fmtDay(month.start)} al {fmtDay(data.today)}
        </p>
        <h2 className="text-subtitle text-[var(--color-ink-deep)]">Gasto contra el presupuesto</h2>
      </header>

      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-display text-[var(--color-ink-deep)]">
          <SpendFigure spend={month} />
        </p>
        <p className="text-body text-[var(--color-ink-soft)]">
          {fmtBudgetPct(pct)} de {fmtUsd(data.monthly_budget_usd * 1_000_000)}
        </p>
      </div>
      <SpendBar pct={pct} over={level === "over"} className="h-3" />

      {warnings.length > 0 ? (
        <div
          role="status"
          className={cn(
            "flex flex-col gap-1 rounded-[var(--radius-md)] border px-4 py-3 text-body-sm",
            level === "over"
              ? "border-[var(--color-error)] bg-[var(--color-error-soft)] text-[var(--color-ink-deep)]"
              : "border-[var(--color-border-strong)] bg-[var(--color-bg-soft)] text-[var(--color-ink-deep)]",
          )}
        >
          {warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {notes.map((note) => (
        <p key={note} className="text-body-sm text-[var(--color-ink-soft)]">
          {note}
        </p>
      ))}
      <p className="text-body-sm text-[var(--color-ink-soft)]">
        Cuenta solo el uso dentro de la app. Las pruebas hechas por fuera gastan del mismo
        presupuesto y acá no aparecen. Es una referencia: superarlo no corta nada.
      </p>
    </Card>
  );
}
