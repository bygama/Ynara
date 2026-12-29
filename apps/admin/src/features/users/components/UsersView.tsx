"use client";

import { DayLine } from "@/components/charts/DayLine";
import { WeekMap } from "@/components/charts/WeekMap";
import { Block, Figure } from "@/components/ui/Block";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { GrantPremiumForm } from "@/features/plans/components/GrantPremiumForm";
import { beforeCopy } from "@/lib/compare";
import { fmtInt } from "@/lib/time";
import { type RangeId, useRangeStore } from "@/stores/range";
import { useUsers } from "../hooks/useUsers";
import type { AdminUsersOutT } from "../schemas";
import { PeopleList } from "./PeopleList";

/** Personas: cuántas charlaron, cuántas se sumaron, quiénes son y cuándo la usan. */
export function UsersView() {
  const range = useRangeStore((s) => s.range);
  const { data, isError, isFetching, refetch } = useUsers(range);

  return (
    <div className="flex flex-col gap-10">
      {data ? (
        <Activity data={data} range={range} />
      ) : isError ? (
        <LoadError what="la actividad" onRetry={() => refetch()} retrying={isFetching} />
      ) : (
        <Skeleton label="la actividad" className="h-72" />
      )}

      <PeopleList range={range} />

      <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
        {data ? (
          <Block
            title="Cuándo la usan"
            note="Charlas por día en las últimas semanas. No cambia con el período."
          >
            <WeekMap cells={data.heatmap} />
          </Block>
        ) : null}
        <GrantPremiumForm />
      </div>
    </div>
  );
}

function Activity({ data, range }: { data: AdminUsersOutT; range: RangeId }) {
  const { people, signups } = data;
  const joined = signups.reduce((sum, s) => sum + s.count, 0);
  const showDays = range !== "24h";

  return (
    <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
      {people ? (
        <Block title="Charlaron">
          <Figure value={fmtInt(people.active)}>
            de {fmtInt(people.total)} personas. {beforeCopy(people.previous_active, range)}
          </Figure>
          {showDays ? (
            <DayLine points={people.active_series} label="Personas que charlaron por día" />
          ) : null}
        </Block>
      ) : null}
      <Block title="Se sumaron">
        <Figure value={fmtInt(people?.new ?? joined)}>
          {people
            ? beforeCopy(people.previous_new, range)
            : "personas que crearon su cuenta en el período."}
        </Figure>
        {showDays ? (
          <DayLine
            points={signups.map(({ date, count }) => ({ date, value: count }))}
            label="Cuentas nuevas por día"
          />
        ) : null}
      </Block>
    </div>
  );
}
