"use client";

import Link from "next/link";
import { type ReactNode, useState } from "react";
import { DayLine } from "@/components/charts/DayLine";
import { Block, Figure } from "@/components/ui/Block";
import { ChipGroup } from "@/components/ui/ChipGroup";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/cn";
import { RANGE_IDS, useRangeStore } from "@/stores/range";
import { USAGE_DAYS, type UsageDays, useUsage } from "../hooks/useUsage";
import type { AdminUsageOutT, SpendT, UsageDayRowT } from "../schemas";
import {
  budgetStatus,
  fmtSpend,
  fmtUsd,
  isIncomplete,
  missingCalls,
  missingNotes,
  type PersonSummary,
  periodSpend,
  plural,
  spendByDay,
  spendByModel,
  spendByPerson,
  spendByPlan,
} from "../summary";
import { MonthSpend } from "./MonthSpend";
import { SpendFigure } from "./SpendFigure";

const DAY_OPTIONS = USAGE_DAYS.map((days) => ({ value: String(days), label: `${days} días` }));

const PLAN_LABEL: Record<UsageDayRowT["plan"], string> = { free: "Gratuito", premium: "Premium" };

const GRID = "grid gap-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-16";

/**
 * Gasto: primero el mes contra el presupuesto, que no depende del período, y después el
 * período elegido. El selector es propio porque acá se cuentan días calendario.
 */
export function UsageView() {
  const [days, setDays] = useState<UsageDays>(30);
  const { data, isError, isFetching, isPlaceholderData, refetch } = useUsage(days);

  const selector = (
    <ChipGroup
      label="Período"
      options={DAY_OPTIONS}
      value={String(days)}
      onChange={(value) => setDays(USAGE_DAYS.find((d) => String(d) === value) ?? days)}
    />
  );

  // El selector queda a mano: si falla un período, se puede volver a otro.
  if (isError) {
    return (
      <div className="flex flex-col gap-10">
        {selector}
        <LoadError what="el gasto" onRetry={() => refetch()} retrying={isFetching} />
      </div>
    );
  }
  if (!data) return <Skeleton label="el gasto" className="h-96" />;

  return (
    <div className="flex flex-col gap-10">
      <Month data={data} />
      <div className="flex flex-col gap-6">
        {selector}
        <div
          aria-busy={isPlaceholderData}
          className={cn(
            "transition-opacity duration-[var(--duration-fast)]",
            isPlaceholderData && "opacity-60",
          )}
        >
          <Period data={data} />
        </div>
      </div>
    </div>
  );
}

function Month({ data }: { data: AdminUsageOutT }) {
  const { level, warnings } = budgetStatus(data);
  return (
    <div className={GRID}>
      <div className="flex flex-col gap-4">
        <MonthSpend usage={data} link={false} />
        {warnings.length > 0 ? (
          <div
            role="status"
            className={cn(
              "flex flex-col gap-1 rounded-[var(--radius-md)] px-4 py-3 text-[var(--color-ink-deep)]",
              level === "over" ? "bg-[var(--color-error-soft)]" : "bg-[var(--color-bg-soft)]",
            )}
          >
            {warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        ) : null}
      </div>
      <div className="text-body-sm flex max-w-[var(--measure-prose)] flex-col gap-2 tabular-nums text-[var(--color-ink-soft)]">
        <p>
          El presupuesto es una referencia: si se pasa, acá se avisa pero no se corta nada. Las
          pruebas hechas por fuera de la app gastan del mismo saldo y no aparecen.
        </p>
        {missingNotes(data.month).map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
    </div>
  );
}

function Period({ data }: { data: AdminUsageOutT }) {
  if (data.rows.length === 0) {
    return (
      <EmptyStateCard
        title={`Nadie usó la IA en los últimos ${data.days} días.`}
        hint={data.days < 90 ? "Probá con un período más largo." : undefined}
      />
    );
  }
  const total = periodSpend(data.rows);
  const people = spendByPerson(data.rows);
  const points = spendByDay(data)
    .map((d) => ({ date: d.day, value: d.cost_micros }))
    .reverse();

  return (
    <div className="flex flex-col gap-10">
      <div className={GRID}>
        <Block title="Gasto por día">
          <Figure value={<SpendFigure spend={total} />}>
            en los últimos {data.days} días.
            {isIncomplete(total) ? ` ${missingCalls(total)}` : ""}
          </Figure>
          <DayLine points={points} label="Gasto por día" format={fmtUsd} />
        </Block>
        <People people={people} days={data.days} />
      </div>
      <Models data={data} total={total} />
    </div>
  );
}

/** El promedio por plan; quién gastó cuánto está en Personas, con su nombre. */
function People({ people, days }: { people: PersonSummary[]; days: number }) {
  const setRange = useRangeStore((s) => s.setRange);
  // Personas abre en el mismo período, así los números coinciden.
  const range = RANGE_IDS.find((id) => id === `${days}d`);
  return (
    <Block
      title="Lo que cuesta cada persona"
      note="El promedio de quienes la usaron en el período, según el plan que tienen hoy."
    >
      <dl className="flex flex-col tabular-nums">
        {spendByPlan(people).map(({ plan, people: count, average, spend }) => (
          <Row
            key={plan}
            label={PLAN_LABEL[plan]}
            value={average ? fmtSpend(average) : "—"}
            detail={
              count === 0
                ? "Nadie la usó con este plan."
                : `${plural(count, "persona", "personas")}, ${fmtSpend(spend)} en total.`
            }
          />
        ))}
      </dl>
      <Link
        href="/personas"
        onClick={() => range && setRange(range)}
        className="text-body-sm self-start font-semibold text-[var(--color-accent)] underline-offset-4 hover:underline"
      >
        Ver el gasto de cada una
      </Link>
    </Block>
  );
}

function Models({ data, total }: { data: AdminUsageOutT; total: SpendT }) {
  return (
    <Block title="Qué modelos se usaron">
      <dl className="flex flex-col tabular-nums">
        {spendByModel(data.rows).map(({ model, priced, spend, calls }) => {
          const share = (spend.cost_micros * 100) / Math.max(1, total.cost_micros);
          return (
            <Row
              key={model}
              label={model}
              value={fmtSpend(spend)}
              detail={
                priced
                  ? `${plural(calls, "llamada", "llamadas")}, ${Math.round(share)}% del gasto.`
                  : `${plural(calls, "llamada", "llamadas")}. Sin precio cargado: su gasto no se conoce.`
              }
            />
          );
        })}
      </dl>
    </Block>
  );
}

function Row({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0">
      <dt className="break-words font-semibold text-[var(--color-ink-deep)]">{label}</dt>
      <dd className="text-right text-[var(--color-ink-deep)]">{value}</dd>
      <dd className="text-body-sm col-span-2 text-[var(--color-ink-soft)]">{detail}</dd>
    </div>
  );
}
