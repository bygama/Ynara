"use client";

import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

export type CornerChip = {
  id: string;
  label: string;
  /**
   * Subtítulo, debajo del rótulo (el «por qué» de una sugerencia). Es la
   * descripción del botón (`aria-describedby`), no parte de su nombre: el nombre
   * sigue siendo el `label`.
   */
  sub?: string;
  onClick: () => void;
  /** Con un booleano el chip es un filtro (`aria-pressed`). */
  pressed?: boolean;
  /** Chip lleno, en superficie de marca (la acción destacada del rincón). */
  primary?: boolean;
};

type Props = {
  title: string;
  chips: readonly CornerChip[];
  /** Tope de chips por página. Sin tope, pagina según lo que entra (hasta 3 filas). */
  perPage?: number;
  className?: string;
};

/** Corta la lista en páginas de `size`. */
function chunk<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) return [[]];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages;
}

/**
 * Chips del rincón, con paginado (demo `ui.js → cornerChips`). Llenan hasta tres
 * filas; si no entran, aparecen los segmentos para pasar de página y las páginas
 * se deslizan con el resorte suave. Las páginas que no se ven quedan `inert`.
 */
export function CornerChips({ title, chips, perPage, className }: Props) {
  const viewRef = useRef<HTMLDivElement>(null);
  const subId = useId();
  const [sizes, setSizes] = useState<number[] | null>(null);
  const [page, setPage] = useState(0);

  // Mide cuántos chips entran por página: con todos en una sola, corta donde la
  // fila siguiente quedaría debajo del tope de la vista.
  const signature = chips.map((c) => `${c.label}\u0001${c.sub ?? ""}`).join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` resume rótulos y subtítulos (lo único que cambia el tamaño de los chips).
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const measure = () => {
      const cap = Number.parseFloat(getComputedStyle(view).maxHeight);
      const limit = Number.isFinite(cap) ? cap : view.clientHeight;
      const probe = view.querySelector<HTMLElement>("[data-probe]");
      if (!probe || !limit) return;
      const buttons = Array.from(probe.querySelectorAll<HTMLElement>("button"));
      if (buttons.length === 0) return;
      const pad = Number.parseFloat(getComputedStyle(probe).paddingBottom) || 0;
      const next: number[] = [];
      let count = 0;
      let base: number | null = null;
      for (const b of buttons) {
        if (base === null) base = b.offsetTop - pad;
        const bottom = b.offsetTop - base + b.offsetHeight;
        if (count > 0 && (bottom > limit || (perPage !== undefined && count >= perPage))) {
          next.push(count);
          count = 0;
          base = b.offsetTop - pad;
        }
        count++;
      }
      if (count) next.push(count);
      setSizes((prev) => (prev && prev.join() === next.join() ? prev : next));
    };
    setSizes(null);
    const raf = requestAnimationFrame(measure);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    ro?.observe(view);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [signature, perPage]);

  // Mientras mide, una sola página con todo (la sonda). Sin medida (jsdom), el tope.
  const measuring = sizes === null;
  const pages: CornerChip[][] = measuring
    ? [chips.slice()]
    : (() => {
        const out: CornerChip[][] = [];
        let i = 0;
        for (const n of sizes) {
          out.push(chips.slice(i, i + n));
          i += n;
        }
        if (i < chips.length) out.push(...chunk(chips.slice(i), perPage ?? chips.length));
        return out;
      })();
  const current = Math.min(page, pages.length - 1);

  return (
    <section className={cn("y-cc", className)} aria-label={title}>
      <h2 className="y-cc-title">{title}</h2>
      <div ref={viewRef} className="y-cc-view">
        <div className="y-cc-track" style={{ "--page": current } as CSSProperties}>
          {pages.map((group, pi) => (
            <div
              // Las páginas no tienen identidad propia: su posición es su clave.
              // biome-ignore lint/suspicious/noArrayIndexKey: la página es su posición.
              key={pi}
              className="y-cc-page"
              data-probe={measuring ? "" : undefined}
              inert={!measuring && pi !== current}
              aria-hidden={!measuring && pi !== current ? true : undefined}
            >
              {group.map((chip, ci) => (
                <button
                  key={chip.id}
                  type="button"
                  className={cn("y-cchip", chip.primary && "is-primary", chip.sub && "has-sub")}
                  aria-pressed={chip.pressed === undefined ? undefined : chip.pressed}
                  // Por posición, no por `chip.id`: un id con espacios rompería la lista de ids.
                  aria-describedby={chip.sub ? `${subId}-${pi}-${ci}` : undefined}
                  onClick={chip.onClick}
                >
                  {chip.sub ? (
                    <>
                      <span className="y-cchip-label">{chip.label}</span>
                      {/* Oculto del nombre; lo lee `aria-describedby` (que sí toma lo oculto). */}
                      <span id={`${subId}-${pi}-${ci}`} className="y-cchip-sub" aria-hidden>
                        {chip.sub}
                      </span>
                    </>
                  ) : (
                    chip.label
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
      {pages.length > 1 ? (
        // biome-ignore lint/a11y/useSemanticElements: un grupo de botones de paginado, no un fieldset de formulario.
        <div className="y-cc-pager" role="group" aria-label="Páginas">
          {pages.map((_, pi) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: el segmento es la página.
              key={pi}
              type="button"
              aria-label={`Página ${pi + 1} de ${pages.length}`}
              aria-current={pi === current ? "true" : undefined}
              onClick={() => setPage(pi)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
