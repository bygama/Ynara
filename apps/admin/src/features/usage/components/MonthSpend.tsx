import { Block, Figure } from "@/components/ui/Block";
import { cn } from "@/lib/cn";
import type { AdminUsageOutT } from "../schemas";
import { fmtUsd, isIncomplete, missingCalls, monthName, monthPace } from "../summary";
import { SpendFigure } from "./SpendFigure";

/** Lo gastado en el mes contra el presupuesto, y a dónde llega a este ritmo. */
export function MonthSpend({ usage, link = true }: { usage: AdminUsageOutT; link?: boolean }) {
  const { month } = usage;
  const { pct, projectedMicros, projectedPct } = monthPace(usage);
  const budget = fmtUsd(usage.monthly_budget_usd * 1_000_000);

  return (
    <Block
      title={`Gasto de ${monthName(month.start)}`}
      link={link ? { href: "/gasto", label: "Ver gasto" } : undefined}
    >
      <Figure value={<SpendFigure spend={month} />}>
        de {budget}, solo lo que se usó en la app.
        {isIncomplete(month) ? ` ${missingCalls(month)}` : ""}
      </Figure>
      <div aria-hidden className="relative h-6">
        <span className="absolute inset-x-0 top-[11px] h-0.5 rounded-full bg-[var(--color-border)]" />
        <span
          className={cn(
            "absolute left-0 top-[11px] h-0.5 rounded-full",
            pct >= 100 ? "bg-[var(--color-error)]" : "bg-[var(--color-accent)]",
          )}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
        {projectedPct !== null ? (
          <span
            className="absolute top-[5px] h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-[var(--color-accent)] bg-[var(--color-bg-canvas)]"
            style={{ left: `${Math.min(99, projectedPct)}%` }}
          />
        ) : null}
        <span
          className={cn(
            "absolute top-1.5 h-3 w-3 -translate-x-1/2 rotate-45 rounded-[3px]",
            pct >= 100 ? "bg-[var(--color-error)]" : "bg-[var(--color-accent)]",
          )}
          style={{ left: `${Math.min(99, Math.max(1, pct))}%` }}
        />
      </div>
      {projectedMicros !== null ? (
        <p className="text-body-sm tabular-nums text-[var(--color-ink-soft)]">
          A este ritmo, {isIncomplete(month) ? "al menos" : "unos"}{" "}
          <strong className="text-[var(--color-ink)]">{fmtUsd(projectedMicros)}</strong> a fin de
          mes.
        </p>
      ) : null}
    </Block>
  );
}
