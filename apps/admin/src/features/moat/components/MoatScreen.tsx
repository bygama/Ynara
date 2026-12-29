"use client";

import { DayLine } from "@/components/charts/DayLine";
import { Block, Figure } from "@/components/ui/Block";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { useMoat } from "@/features/moat/hooks/useMoat";
import type { AdminMoatOutT } from "@/features/moat/schemas";
import { relativeTime } from "@/lib/relativeTime";
import { fmtInt, RANGE_HUMAN } from "@/lib/time";
import { type RangeId, useRangeStore } from "@/stores/range";
import { LAYERS } from "../layers";

const GRID = "grid gap-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-16";

/** Memoria: cuántos recuerdos hay, de qué tipo, cuántos se suman y si está al día. */
export function MoatScreen() {
  const range = useRangeStore((s) => s.range);
  const { data, isError, isFetching, refetch } = useMoat(range);

  if (isError) {
    return <LoadError what="la memoria" onRetry={() => refetch()} retrying={isFetching} />;
  }
  if (!data) return <Skeleton label="la memoria" className="h-96" />;

  const total = LAYERS.reduce((sum, { id }) => sum + data.counts[id], 0);
  if (total === 0) {
    return (
      <EmptyStateCard
        title="Todavía no hay recuerdos."
        hint="Aparecen cuando alguien charla y le cuenta algo de su vida."
      />
    );
  }
  return (
    <div className="flex flex-col gap-10">
      <Growth data={data} total={total} range={range} />
      <Health data={data} />
    </div>
  );
}

function Growth({ data, total, range }: { data: AdminMoatOutT; total: number; range: RangeId }) {
  const added = new Map(
    data.growth.map(({ key, points }) => [key, points.reduce((sum, p) => sum + p.value, 0)]),
  );
  const addedTotal = [...added.values()].reduce((sum, n) => sum + n, 0);
  const byDay = new Map<string, number>();
  for (const { points } of data.growth) {
    for (const { date, value } of points) byDay.set(date, (byDay.get(date) ?? 0) + value);
  }

  return (
    <div className={GRID}>
      <Block title="Recuerdos nuevos">
        <Figure value={fmtInt(addedTotal)}>
          en {RANGE_HUMAN[range]}. En total hay {fmtInt(total)}.
        </Figure>
        {range === "24h" ? null : (
          <DayLine
            points={[...byDay].map(([date, value]) => ({ date, value }))}
            label="Recuerdos nuevos por día"
          />
        )}
      </Block>
      <Block title="De qué tipo son">
        <dl className="flex flex-col tabular-nums">
          {LAYERS.map(({ id, label, blurb }) => (
            <div
              key={id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0"
            >
              <dt className="font-semibold text-[var(--color-ink-deep)]">{label}</dt>
              <dd className="text-right text-[var(--color-ink-deep)]">{fmtInt(data.counts[id])}</dd>
              <dd className="text-body-sm text-[var(--color-ink-soft)]">{blurb}</dd>
              <dd className="text-body-sm text-right text-[var(--color-ink-soft)]">
                {fmtInt(added.get(id) ?? 0)} en el período
              </dd>
            </div>
          ))}
        </dl>
      </Block>
    </div>
  );
}

function Health({ data }: { data: AdminMoatOutT }) {
  const { backlog, recent_episodic } = data.consolidation;
  const { healthy_count: healthy, stale_count: stale } = data.procedural;
  const latest = Math.max(...recent_episodic.map((e) => Date.parse(e.occurred_at)));

  return (
    <div className={GRID}>
      <Block
        title="Charlas por guardar"
        note="Cuando una charla termina, Ynara la repasa y guarda lo que vale la pena recordar."
      >
        <Figure value={fmtInt(backlog)}>
          {backlog === 0 ? "Está al día." : "Terminaron y todavía no pasaron a la memoria."}
          {recent_episodic.length > 0
            ? ` El momento más nuevo que guardó es de ${relativeTime(latest)}.`
            : ""}
        </Figure>
      </Block>
      <Block
        title="Costumbres vencidas"
        note="Una costumbre se vence cuando pasa mucho tiempo sin volver a aparecer."
      >
        <Figure value={fmtInt(stale)}>de {fmtInt(healthy + stale)} que aprendió.</Figure>
      </Block>
    </div>
  );
}
