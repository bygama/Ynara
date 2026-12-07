"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BackLink } from "@/components/ui/BackLink";
import { ChipGroup } from "@/components/ui/ChipGroup";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { LivingField } from "@/components/ui/LivingField";
import { Toast } from "@/components/ui/Toast";
import { useActiveMode } from "@/hooks/useActiveMode";
import { type TimelineFilter, useMemoryTimeline } from "../api";
import { takeMemoryFlash } from "../flash";
import { LAYER_BY_ID, MEMORY_LAYERS } from "../layers";
import { groupByBucket } from "../timeline";
import { MemorySearchLink } from "./MemorySearchLink";
import { MemoryTimelineSkeleton } from "./MemoryTimelineSkeleton";
import { TimelineEntryRow } from "./TimelineEntryRow";

// "Todo" + las 3 capas. Las labels de capa salen de la fuente única
// (`MEMORY_LAYERS`) para no duplicar "Hechos/Momentos/Costumbres".
const FILTER_OPTIONS: readonly { value: TimelineFilter; label: string }[] = [
  { value: "all", label: "Todo" },
  ...MEMORY_LAYERS.map((l) => ({ value: l.id, label: l.label })),
];

const noopSubscribe = () => () => {};
// El acuse flash es una lectura DESTRUCTIVA de sessionStorage (devuelve null en
// SSR). Se levanta vía useSyncExternalStore para evitar el render extra vacío de
// un useState+useEffect de montaje: el snapshot de server es null (matchea el
// HTML del server → sin hydration mismatch) y el del cliente lee+borra la key
// una sola vez. El `read` se cachea por instancia (ref) para que getSnapshot
// sea estable y la lectura destructiva no se repita en cada render ni con el
// doble-mount de StrictMode.
const getFlashServerSnapshot = () => null;

/**
 * Vista **Memoria** (timeline, wireframe 17 / build-plan C1). Conecta a
 * `GET /v1/memory` vía `useMemoryTimeline` y resuelve los 4 estados: cargando
 * (skeleton), error (con reintento), vacío (estado editorial) y la lista
 * cronológica agrupada por bucket temporal.
 *
 * Sube fidelidad sobre el wireframe con el design system v2: header editorial,
 * filtros por capa con etiquetas cálidas, badges del set de íconos propio.
 */
export function MemoryView() {
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const { data, isPending, isError, refetch, isFetching } = useMemoryTimeline(filter);
  const activeMode = useActiveMode();

  // `now` estable durante la vida de la vista: ancla los buckets y las fechas
  // relativas sin re-evaluar en cada render.
  const [now] = useState(() => new Date());
  const groups = useMemo(() => (data ? groupByBucket(data, now) : []), [data, now]);

  // Acuse de una acción de la vista de detalle que navegó hasta acá (p.ej.
  // "Recuerdo borrado."), sembrado en sessionStorage y consumido (lectura
  // destructiva) una sola vez en el browser. `flashRead` cachea la lectura por
  // instancia para que `getSnapshot` sea estable; el dismiss es estado local
  // que pisa el acuse leído.
  const flashRead = useRef<{ done: boolean; value: string | null }>({ done: false, value: null });
  const getFlashSnapshot = () => {
    if (!flashRead.current.done) {
      flashRead.current = { done: true, value: takeMemoryFlash() };
    }
    return flashRead.current.value;
  };
  const flashMessage = useSyncExternalStore(
    noopSubscribe,
    getFlashSnapshot,
    getFlashServerSnapshot,
  );
  const [flashDismissed, setFlashDismissed] = useState(false);
  const flash = flashDismissed ? null : flashMessage;

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo de Memoria (network: red de nodos con hilos marcados,
          DESIGN.md §2.2), teñido por el modo activo del usuario. */}
      <LivingField variant="network" modeId={activeMode} />

      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-6 pb-10 pt-6 lg:pt-10">
        {/* Solo en el celular: ahí Memoria no tiene pestaña propia y se entra desde
            Vos. En la compu ya está en la barra lateral. */}
        <BackLink href="/tu" className="lg:hidden">
          Vos
        </BackLink>

        <header className="flex flex-col gap-2">
          <h1 className="text-title text-[var(--color-ink-deep)]">Memoria</h1>
          <p className="text-body text-[var(--color-ink-soft)]">
            Todo lo que Ynara fue guardando con vos, en orden.
          </p>
        </header>

        <MemorySearchLink />

        <div className="flex flex-col gap-2">
          <ChipGroup
            label="Filtrar por tipo"
            options={FILTER_OPTIONS}
            value={filter}
            onChange={setFilter}
            // En el celular los cuatro no entran en un renglón: «Costumbres»
            // quedaba cortado contra el borde.
            narrow="grid"
          />
          {/* Blurb de la capa elegida: explica qué guarda cada una (pilar de las
              3 capas), en vez de dejar "Hechos/Momentos/Costumbres" sin contexto. */}
          {filter !== "all" ? (
            <p className="text-body-sm text-[var(--color-ink-soft)]">{LAYER_BY_ID[filter].blurb}</p>
          ) : null}
        </div>

        {isPending ? (
          <MemoryTimelineSkeleton />
        ) : isError ? (
          <EmptyStateCard
            title="No pudimos traer tu memoria"
            hint="Puede ser un problema de conexión. Probá de nuevo."
            action={
              <button
                type="button"
                onClick={() => refetch()}
                disabled={isFetching}
                className="text-button text-[var(--color-ink)] underline underline-offset-4 disabled:opacity-50"
              >
                Reintentar
              </button>
            }
          />
        ) : groups.length === 0 ? (
          <EmptyStateCard
            title="Todavía no hay nada acá"
            hint="A medida que charlen, Ynara va a ir recordando lo importante. Esto se llena solo."
          />
        ) : (
          <div className="flex flex-col gap-8">
            {(() => {
              // Índice continuo entre grupos para que el stagger no se reinicie.
              let runningIndex = 0;
              return groups.map((group) => (
                <section key={group.bucket} className="flex flex-col gap-3">
                  <h2 className="text-caption text-[var(--color-ink-soft)]">{group.bucket}</h2>
                  <ul className="flex flex-col divide-y divide-[var(--color-border)]">
                    {group.entries.map((entry) => (
                      <TimelineEntryRow
                        key={`${entry.layer}:${entry.ref}`}
                        entry={entry}
                        now={now}
                        index={runningIndex++}
                      />
                    ))}
                  </ul>
                </section>
              ));
            })()}
          </div>
        )}
      </div>

      <Toast
        message={flash ?? ""}
        visible={flash !== null}
        variant="success"
        onDismiss={() => setFlashDismissed(true)}
      />
    </div>
  );
}
