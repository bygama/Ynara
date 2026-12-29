"use client";

import { ModeDots } from "@/components/charts/ModeDots";
import { Block } from "@/components/ui/Block";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { plural } from "@/features/usage/summary";
import { fmtInt, fmtMin, fmtPct } from "@/lib/time";
import { useModes } from "../hooks/useModes";

/** Cuántas charlas hubo de cada modo y cuánto duran. */
export function ModesView() {
  const { data, isError, isFetching, refetch } = useModes();

  if (isError) {
    return <LoadError what="los modos" onRetry={() => refetch()} retrying={isFetching} />;
  }
  if (!data) return <Skeleton label="los modos" className="h-72" />;
  if (data.total === 0) {
    return <EmptyStateCard title="Nadie charló en este período." hint="Probá con uno más largo." />;
  }

  const closed = data.duration.reduce((sum, d) => sum + d.closed_sessions, 0);
  const open = data.duration.reduce((sum, d) => sum + d.open_sessions, 0);
  return (
    <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
      <Block title="Charlas de cada modo" note={`${fmtInt(data.total)} en total.`}>
        <ModeDots
          data={data.mix.map(({ mode, sessions }) => ({ mode, value: sessions }))}
          format={(n) => `${fmtInt(n)} (${fmtPct((n * 100) / data.total)})`}
        />
      </Block>
      <Block title="Cuánto duran" note={durationNote(closed, open)}>
        <ModeDots
          data={data.duration.map(({ mode, avg_minutes, closed_sessions }) => ({
            mode,
            // Sin charlas terminadas el backend manda 0: no es que duren cero minutos.
            value: closed_sessions === 0 ? null : avg_minutes,
          }))}
          format={fmtMin}
        />
      </Block>
    </div>
  );
}

function durationNote(closed: number, open: number): string {
  const average =
    closed === 0
      ? "Todavía no terminó ninguna charla."
      : `Promedio de ${plural(closed, "charla terminada", "charlas terminadas")}.`;
  if (open === 0) return average;
  return `${average} ${open === 1 ? "La que sigue abierta no cuenta" : `Las ${fmtInt(open)} que siguen abiertas no cuentan`}.`;
}
