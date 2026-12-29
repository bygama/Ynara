"use client";

import { DayLine } from "@/components/charts/DayLine";
import { ModeDots } from "@/components/charts/ModeDots";
import { PageHeader } from "@/components/shell/PageHeader";
import { Block, Figure } from "@/components/ui/Block";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { useMoat } from "@/features/moat/hooks/useMoat";
import { useOverview } from "@/features/overview/hooks/useOverview";
import { useSystem } from "@/features/system/hooks/useSystem";
import { MonthSpend } from "@/features/usage/components/MonthSpend";
import { useUsage } from "@/features/usage/hooks/useUsage";
import { useUsers } from "@/features/users/hooks/useUsers";
import { compareCopy } from "@/lib/compare";
import { fmtInt } from "@/lib/time";
import { type RangeId, useRangeStore } from "@/stores/range";
import { readStatus, statusHeadline } from "../status";
import { HomeStatus } from "./HomeStatus";

const TODAY = new Intl.DateTimeFormat("es-AR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "America/Argentina/Buenos_Aires",
});

function today(): string {
  const text = TODAY.format(new Date()).replace(",", "");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * Inicio: si hay algo para mirar, cuánto va del mes y cómo la usa la gente. Cada bloque
 * espera su dato; si el estado no llega, el título lo dice en vez de dar todo por bueno.
 */
export function HomeView() {
  const range = useRangeStore((s) => s.range);
  const system = useSystem();
  const usage = useUsage(30);
  // Lo que falta guardar no depende del período: así el estado no se recarga al cambiarlo.
  const moat = useMoat("7d");

  // Con error manda el error: el dato que quedó guardado es de antes.
  const status =
    system.data && !system.isError
      ? readStatus({
          system: system.data,
          backlog: moat.data?.consolidation.backlog,
          usage: usage.data,
        })
      : null;

  const loading = usage.isPending || moat.isPending;
  const unread = [
    ...(status?.creditUnknown ? ["si queda saldo de IA"] : []),
    ...(usage.isError ? ["el gasto del mes"] : []),
    ...(moat.isError ? ["cómo va la memoria"] : []),
  ];
  const issues = status?.issues.length ?? 0;
  const complete = unread.length === 0;

  const title = system.isError
    ? "No pudimos ver cómo está todo"
    : !status || (issues === 0 && loading)
      ? "Revisando cómo está todo"
      : statusHeadline(issues, complete);
  const lead = `${today()}${issues === 1 && complete && !loading ? " Lo demás anda bien." : ""}`;

  const missing = complete ? null : `Falta un dato: no sabemos ${unread.join(" ni ")}.`;
  const calm = loading
    ? "Las piezas contestan. Falta leer el gasto y la memoria."
    : status?.fakeAi
      ? "La IA es de prueba: contesta un simulador."
      : status?.singleProvider
        ? "Hay una sola IA contratada: si un día falla, no hay otra que conteste."
        : "No hay nada para hacer.";

  return (
    <section className="flex flex-col gap-10">
      <PageHeader title={title} lead={lead} range />

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-16">
        {status ? (
          <HomeStatus
            issues={status.issues}
            nodes={status.nodes}
            calm={missing ?? calm}
            missing={missing}
          />
        ) : system.isError ? (
          <LoadError
            what="el estado"
            onRetry={() => system.refetch()}
            retrying={system.isFetching}
          />
        ) : (
          <Skeleton label="el estado" className="h-64" />
        )}
        {usage.data ? (
          <MonthSpend usage={usage.data} />
        ) : usage.isError ? (
          <LoadError what="el gasto" onRetry={() => usage.refetch()} retrying={usage.isFetching} />
        ) : (
          <Skeleton label="el gasto" className="h-48" />
        )}
      </div>

      <HomeActivity range={range} />
    </section>
  );
}

/** Las charlas del período, quiénes charlaron y para qué. */
function HomeActivity({ range }: { range: RangeId }) {
  const { data, isError, isFetching, refetch } = useOverview(range);
  const people = useUsers(range).data?.people;

  if (isError) {
    return <LoadError what="las charlas" onRetry={() => refetch()} retrying={isFetching} />;
  }
  if (!data) return <Skeleton label="las charlas" className="h-72" />;

  const { sessions } = data.kpis;
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-16">
      <Block title="Charlas" link={{ href: "/personas", label: "Ver personas" }}>
        <Figure value={fmtInt(sessions.value)}>
          {compareCopy(sessions.delta, range)}
          {people ? ` ${peopleCopy(people)}` : ""}
        </Figure>
        {range === "24h" ? null : <DayLine points={data.sessions_series} label="Charlas por día" />}
      </Block>
      <Block title="Para qué la usan" link={{ href: "/personas/modos", label: "Ver modos" }}>
        {sessions.value === 0 ? (
          <p className="text-[var(--color-ink-soft)]">Nadie charló en este período.</p>
        ) : (
          <ModeDots data={data.mode_mix} />
        )}
      </Block>
    </div>
  );
}

function peopleCopy({ active, new: fresh }: { active: number; new: number }): string {
  const who = active === 1 ? "Charló 1 persona" : `Charlaron ${fmtInt(active)} personas`;
  if (fresh === 0) return `${who}.`;
  return `${who} y ${fresh === 1 ? "se sumó 1" : `se sumaron ${fmtInt(fresh)}`}.`;
}
