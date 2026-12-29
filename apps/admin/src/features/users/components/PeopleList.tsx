"use client";

import { Block } from "@/components/ui/Block";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/Skeleton";
import { fmtUsd } from "@/features/usage/summary";
import { relativeTime } from "@/lib/relativeTime";
import { fmtDate, fmtInt, RANGE_HUMAN } from "@/lib/time";
import type { RangeId } from "@/stores/range";
import { usePeople } from "../hooks/usePeople";
import type { PersonT } from "../people";

const HEAD = "text-body-sm py-2 font-normal text-[var(--color-ink-soft)]";

/** Lo que hay que saber de la cuenta y no entra en una columna. */
function accountNotes(person: PersonT): string[] {
  const notes: string[] = [];
  if (person.is_team) notes.push("Equipo");
  if (!person.onboarding_completed) notes.push("No terminó el registro");
  if (person.sign_in.includes("google")) notes.push("Entra con Google");
  return notes;
}

function planCopy({ plan, premium_until }: PersonT): string {
  if (plan === "free") return "Gratuito";
  return premium_until ? `Premium hasta el ${fmtDate(premium_until)}` : "Premium";
}

function costCopy({ cost_micros, cost_incomplete }: PersonT): string {
  if (!cost_incomplete) return fmtUsd(cost_micros);
  return cost_micros === 0 ? "sin dato" : `al menos ${fmtUsd(cost_micros)}`;
}

/** Quién es cada persona, cuándo vino por última vez y cuánto usó en el período. */
export function PeopleList({ range }: { range: RangeId }) {
  const query = usePeople(range);

  if (query.isError && !query.data) {
    return (
      <LoadError
        what="la lista de personas"
        onRetry={() => query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!query.data) return <Skeleton label="la lista de personas" className="h-96" />;

  // Si alguien charla entre una página y otra, el orden cambia y puede venir repetido.
  const people = [
    ...new Map(query.data.pages.flatMap((page) => page.items).map((p) => [p.user_id, p])).values(),
  ];
  const total = query.data.pages[0]?.total ?? 0;

  return (
    <Block
      title="Quiénes son"
      note={`Primero, quien charló más recién. ${
        // El gasto se guarda por día: 24 horas caen en dos.
        range === "24h"
          ? "Las charlas son de las últimas 24 horas y el gasto, de ayer y hoy."
          : `Las charlas y el gasto son de ${RANGE_HUMAN[range]}.`
      }`}
    >
      {people.length === 0 ? (
        <p className="text-[var(--color-ink-soft)]">Todavía no hay cuentas.</p>
      ) : null}
      <div
        className="rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-4 py-2 shadow-soft sm:px-6"
        hidden={people.length === 0}
      >
        <table className="w-full border-collapse text-left tabular-nums">
          <thead className="max-md:sr-only">
            <tr>
              <th scope="col" className={HEAD}>
                Persona
              </th>
              <th scope="col" className={HEAD}>
                Última charla
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                Charlas
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                Gasto
              </th>
              <th scope="col" className={`${HEAD} pl-8`}>
                Plan
              </th>
              <th scope="col" className={HEAD}>
                Se sumó
              </th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <PersonRow key={person.user_id} person={person} />
            ))}
          </tbody>
        </table>
      </div>
      {query.hasNextPage ? (
        <div className="flex flex-wrap items-center gap-4">
          <Button
            variant="secondary"
            onClick={() => query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          >
            {query.isFetchingNextPage ? "Cargando…" : "Ver más personas"}
          </Button>
          <p className="text-body-sm tabular-nums text-[var(--color-ink-soft)]">
            {fmtInt(people.length)} de {fmtInt(total)}
            {query.isFetchNextPageError ? ". No pudimos cargar más: probá de nuevo." : ""}
          </p>
        </div>
      ) : null}
    </Block>
  );
}

function PersonRow({ person }: { person: PersonT }) {
  const notes = accountNotes(person);
  const last = person.last_chat_at ? relativeTime(Date.parse(person.last_chat_at)) : null;
  const joined = fmtDate(person.joined_at);
  const cell = "py-3 align-top max-md:hidden";

  return (
    <tr className="border-t border-[var(--color-border)] text-[var(--color-ink)] max-md:first:border-t-0">
      <th scope="row" className="py-3 pr-4 align-top font-normal">
        <span className="block font-semibold text-[var(--color-ink-deep)]">
          {person.display_name?.trim() || "Sin nombre"}
        </span>
        <span className="text-body-sm block break-all text-[var(--color-ink-soft)]">
          {person.email_masked ?? "Sin mail"}
        </span>
        {notes.length > 0 ? (
          <span className="text-body-sm block text-[var(--color-ink-soft)]">
            {notes.join(" · ")}
          </span>
        ) : null}
        {/* En el celular la fila es una ficha: lo de las columnas va acá abajo. */}
        <span className="text-body-sm mt-1 block md:hidden">
          {last ? `Charló ${last}` : "Nunca charló"}, {fmtInt(person.chats)}{" "}
          {person.chats === 1 ? "charla" : "charlas"}, {costCopy(person)}
        </span>
        <span className="text-body-sm block text-[var(--color-ink-soft)] md:hidden">
          {planCopy(person)}, desde el {joined}
        </span>
      </th>
      <td className={cell}>{last ?? "Nunca"}</td>
      <td className={`${cell} text-right`}>{fmtInt(person.chats)}</td>
      <td className={`${cell} text-right`}>{costCopy(person)}</td>
      <td className={`${cell} pl-8`}>{planCopy(person)}</td>
      <td className={cell}>{joined}</td>
    </tr>
  );
}
