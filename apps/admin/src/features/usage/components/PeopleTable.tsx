import { Card } from "@/components/ui/Card";
import { fmtInt } from "@/lib/time";
import { fmtDay, fmtSpend, type PersonSummary, plural } from "../summary";
import { PLAN_LABEL } from "./PlanAverages";

type Props = { people: PersonSummary[] };

const HEAD =
  "sticky top-0 bg-[var(--color-bg)] py-2 text-caption font-normal text-[var(--color-ink-soft)]";

/** Las personas con uso en el período, de mayor a menor gasto. Solo el id corto, opaco. */
export function PeopleTable({ people }: Props) {
  return (
    <Card className="flex flex-col gap-4 tabular-nums">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-subtitle text-[var(--color-ink-deep)]">Gasto por persona</h2>
        <p className="text-body-sm text-[var(--color-ink-soft)]">
          {plural(people.length, "persona activa", "personas activas")}
        </p>
      </header>
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: región con scroll, tiene que recibir foco
        tabIndex={0}
        aria-label="Tabla de gasto por persona"
        className="max-h-96 overflow-auto pr-4 scrollbar-soft outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <table className="w-full min-w-[27rem] whitespace-nowrap border-collapse text-body-sm">
          <thead>
            <tr className="border-b border-[var(--color-border)]">
              <th scope="col" className={`${HEAD} text-left`}>
                Persona
              </th>
              <th scope="col" aria-sort="descending" className={`${HEAD} text-right`}>
                Gasto
              </th>
              <th scope="col" className={`${HEAD} pl-8 text-left`}>
                Plan de hoy
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                Llamadas
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                Último día
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--color-border)]">
            {people.map((p) => (
              <tr key={p.userId} className="h-10">
                <th scope="row" className="text-left font-normal text-[var(--color-ink)]">
                  {p.userId.slice(0, 8)}
                </th>
                <td className="pl-3 text-right text-[var(--color-ink-deep)]">
                  {fmtSpend(p.spend)}
                </td>
                <td className="pl-8 text-[var(--color-ink)]">{PLAN_LABEL[p.plan]}</td>
                <td className="text-right text-[var(--color-ink)]">{fmtInt(p.calls)}</td>
                <td className="text-right text-[var(--color-ink)]">{fmtDay(p.lastDay)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </Card>
  );
}
