import { Card } from "@/components/ui/Card";
import type { SpendT } from "../schemas";
import { type DaySpend, fmtDay, fmtSpend } from "../summary";
import { SpendBar } from "./SpendBar";

type Props = { days: DaySpend[]; total: SpendT };

/** El gasto de cada día del período, del más nuevo al más viejo, con los días en cero. */
export function DailySpend({ days, total }: Props) {
  const max = Math.max(1, ...days.map((d) => d.cost_micros));
  return (
    <Card className="flex h-full flex-col gap-4 tabular-nums">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-col gap-1">
          <p className="text-caption text-[var(--color-ink-soft)]">Últimos {days.length} días</p>
          <h2 className="text-subtitle text-[var(--color-ink-deep)]">Gasto por día</h2>
        </div>
        <p className="text-body-sm text-[var(--color-ink-soft)]">{fmtSpend(total)} en total</p>
      </header>
      {/* Con foco propio para poder recorrer 90 días con el teclado. */}
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: región con scroll, tiene que recibir foco
        tabIndex={0}
        aria-label="Gasto por día"
        className="max-h-80 overflow-y-auto pr-4 scrollbar-soft outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <ul className="flex flex-col gap-2">
          {days.map((d) => (
            <li
              key={d.day}
              className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 text-body-sm sm:grid-cols-[3rem_minmax(0,1fr)_auto]"
            >
              <span className="text-[var(--color-ink-soft)]">{fmtDay(d.day)}</span>
              <SpendBar pct={(d.cost_micros * 100) / max} />
              <span className="col-start-2 text-[var(--color-ink-deep)] sm:col-start-3 sm:min-w-20 sm:text-right">
                {fmtSpend(d)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </Card>
  );
}
