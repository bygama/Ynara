"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ChipGroup } from "@/components/ui/ChipGroup";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { cn } from "@/lib/cn";
import { USAGE_DAYS, type UsageDays, useUsage } from "../hooks/useUsage";
import type { AdminUsageOutT } from "../schemas";
import {
  missingNotes,
  periodSpend,
  spendByDay,
  spendByModel,
  spendByPerson,
  spendByPlan,
} from "../summary";
import { DailySpend } from "./DailySpend";
import { ModelBreakdown } from "./ModelBreakdown";
import { MonthBudget } from "./MonthBudget";
import { PeopleTable } from "./PeopleTable";
import { PlanAverages } from "./PlanAverages";

const DAY_OPTIONS = USAGE_DAYS.map((days) => ({ value: String(days), label: `${days} días` }));

/**
 * Consumo · composición client. Primero el mes contra el presupuesto (no depende del
 * selector) y después el período elegido: promedio por plan, por día, por persona y por
 * modelo. El selector es propio de la pantalla (ver `useUsage`).
 */
export function UsageView() {
  const [days, setDays] = useState<UsageDays>(30);
  const { data, isPending, isError, isPlaceholderData, refetch } = useUsage(days);

  if (isPending) return <UsageSkeleton />;

  const selector = (
    <ChipGroup
      label="Período de esta pantalla"
      options={DAY_OPTIONS}
      value={String(days)}
      onChange={(value) => setDays(USAGE_DAYS.find((d) => String(d) === value) ?? days)}
    />
  );

  // El selector queda a mano: si falla un período, se puede volver a otro.
  if (isError || !data) {
    return (
      <div className="flex flex-col gap-8">
        {selector}
        <EmptyStateCard
          title="No pudimos cargar el consumo."
          hint="Reintentá en unos segundos."
          action={
            <Button variant="secondary" onClick={() => refetch()}>
              Reintentar
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <MonthBudget data={data} />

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
  );
}

function Period({ data }: { data: AdminUsageOutT }) {
  if (data.rows.length === 0) {
    return (
      <EmptyStateCard
        title={`Nadie usó la IA en los últimos ${data.days} días.`}
        hint="Probá con un período más largo."
      />
    );
  }

  const people = spendByPerson(data.rows);
  const total = periodSpend(data.rows);

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
      {missingNotes(total).length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1 text-body-sm tabular-nums text-[var(--color-ink-soft)] lg:col-span-12">
          <p>En este período falta una parte del gasto:</p>
          {missingNotes(total).map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
      <div className="min-w-0 lg:col-span-7">
        <DailySpend days={spendByDay(data)} total={total} />
      </div>
      <div className="min-w-0 lg:col-span-5">
        <PlanAverages plans={spendByPlan(people)} days={data.days} />
      </div>
      <div className="min-w-0 lg:col-span-12">
        <PeopleTable people={people} />
      </div>
      <div className="min-w-0 lg:col-span-12">
        <ModelBreakdown models={spendByModel(data.rows)} total={total} />
      </div>
    </div>
  );
}

/** Skeleton con la forma de la pantalla; el texto es para el lector de pantalla. */
function UsageSkeleton() {
  const block =
    "anim-fade-in rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg-soft)]";
  return (
    <div role="status" className="grid grid-cols-12 gap-8">
      <span className="sr-only">Cargando el consumo…</span>
      <div className={cn(block, "col-span-12 h-52")} />
      <div className={cn(block, "col-span-12 h-80 lg:col-span-7")} />
      <div className={cn(block, "col-span-12 h-80 lg:col-span-5")} />
      <div className={cn(block, "col-span-12 h-72")} />
    </div>
  );
}
