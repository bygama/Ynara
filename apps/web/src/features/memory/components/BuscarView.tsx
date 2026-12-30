"use client";

import { Icon } from "@ynara/ui";
import { useEffect, useState } from "react";
import { BackLink } from "@/components/ui/BackLink";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { LivingField } from "@/components/ui/LivingField";
import { useActiveMode } from "@/hooks/useActiveMode";
import { SEARCH_MIN_LENGTH, useMemorySearch } from "../api";
import { MemoryTimelineSkeleton } from "./MemoryTimelineSkeleton";
import { SearchResultRow } from "./SearchResultRow";

const DEBOUNCE_MS = 250;

/**
 * Vista **Búsqueda** (wireframes 18/19 / build-plan C3). Input con debounce que
 * pega a `GET /v1/memory/search` (PROVISIONAL, mock por ahora) y resuelve los
 * estados: vacío (una línea de ayuda), cargando (skeleton), resultados ("N resultados"
 * + lista) y sin resultados. Sube fidelidad sobre el wireframe de media con el
 * design system v2.
 */
export function BuscarView({ initialQuery = "" }: { initialQuery?: string }) {
  const [input, setInput] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [now] = useState(() => new Date());
  const activeMode = useActiveMode();

  // Debounce: la query efectiva sigue al input con un respiro, así no se dispara
  // un fetch por cada tecla.
  useEffect(() => {
    const id = setTimeout(() => setDebounced(input), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [input]);

  // Sincronizar la query con la URL (?q=) para que el link sea compartible (la
  // página lo promete y la ruta ya lee ?q= como initialQuery). `replaceState`
  // actualiza la barra sin re-navegar ni re-correr el server component por tecla.
  useEffect(() => {
    const q = debounced.trim();
    const url = q ? `/buscar?q=${encodeURIComponent(q)}` : "/buscar";
    window.history.replaceState(null, "", url);
  }, [debounced]);

  const active = debounced.trim().length >= SEARCH_MIN_LENGTH;
  const search = useMemorySearch(debounced);

  // Mensaje conciso para la región viva sr-only (M1): el contenido visual de
  // resultados cambia sin avisar al lector de pantalla, así que anunciamos el
  // estado/recuento al settle de cada búsqueda (debounced, no por tecla).
  const liveStatus = !active
    ? ""
    : search.isLoading
      ? "Buscando…"
      : search.isError
        ? "No pudimos completar la búsqueda."
        : search.data && search.data.total === 0
          ? `Sin resultados para «${search.data.query}».`
          : search.data
            ? `${search.data.total} ${search.data.total === 1 ? "resultado" : "resultados"} para «${search.data.query}».`
            : "";

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo de Búsqueda (network: misma textura que Memoria, de la que
          es una vista hermana — DESIGN.md §2.2), teñido por el modo activo. */}
      <LivingField variant="network" modeId={activeMode} />

      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-6 pb-10 pt-6 lg:pt-10">
        {/* Solo en el celular: Buscar no tiene pestaña propia y busca en Memoria.
            En la compu ya está en la barra lateral. */}
        <BackLink href="/memoria" className="lg:hidden">
          Memoria
        </BackLink>

        <h1 className="text-title text-[var(--color-ink-deep)]">Buscar</h1>

        {/* Buscador como única superficie elevada de la vista (nivel 2: sólido,
            sombra, sin borde). Al enfocar suma el anillo de foco de la casa
            sin perder su sombra, como el campo del chat. */}
        <div className="flex items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-4 elev-2 has-[input:focus-visible]:shadow-[0_0_0_2px_var(--color-bg),0_0_0_4px_var(--color-accent-text),var(--elev-2)]">
          <Icon name="buscar" size={20} className="shrink-0 text-[var(--color-ink-soft)]" />
          <input
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Buscá en tu memoria…"
            aria-label="Buscar en tu memoria"
            // El anillo de foco lo dibuja la caja (arriba); el global se apaga
            // solo acá, inline porque está fuera de capa y le gana a utilities.
            style={{ boxShadow: "none" }}
            className="text-body min-h-[48px] w-full bg-transparent text-[var(--color-ink)] placeholder:text-[var(--color-ink-soft)] focus:outline-none [&::-webkit-search-cancel-button]:appearance-none"
          />
          {input.length > 0 ? (
            <button
              type="button"
              onClick={() => setInput("")}
              aria-label="Limpiar búsqueda"
              className="shrink-0 text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--color-ink)]"
            >
              <Icon name="cerrar" size={18} />
            </button>
          ) : null}
        </div>

        {/* Región viva: anuncia estado/resultados al lector de pantalla (el
            contenido visual de abajo cambia sin avisar — M1). `<output>` ya
            implica role=status + aria-live=polite + aria-atomic; lo explicitamos. */}
        <output aria-live="polite" className="sr-only">
          {liveStatus}
        </output>

        {!active ? (
          // Sin sugerencias fijas: las que había eran palabras de la cuenta de
          // ejemplo y se le mostraban a todo el mundo.
          <p className="text-body-sm text-[var(--color-ink-soft)]">
            Escribí una palabra o un nombre para buscar entre tus recuerdos.
          </p>
        ) : search.isLoading ? (
          <MemoryTimelineSkeleton rows={3} />
        ) : search.isError ? (
          <EmptyStateCard
            title="No pudimos buscar"
            hint="Puede ser un problema de conexión. Probá de nuevo en un momento."
          />
        ) : search.data && search.data.total === 0 ? (
          <EmptyStateCard
            title={`Nada para «${search.data.query}»`}
            hint="Probá con otras palabras, o revisá el timeline completo."
          />
        ) : search.data ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-caption text-[var(--color-ink-soft)]">
              {search.data.total} {search.data.total === 1 ? "resultado" : "resultados"}
            </h2>
            <ul
              aria-busy={search.isFetching}
              className="flex flex-col divide-y divide-[var(--color-border)]"
            >
              {search.data.results.map((hit, i) => (
                <SearchResultRow
                  key={`${hit.layer}:${hit.ref}`}
                  hit={hit}
                  now={now}
                  index={i}
                  query={search.data.query}
                />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
