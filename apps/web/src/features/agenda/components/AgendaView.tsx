"use client";

import { followToday } from "@ynara/core/features/today";
import { useState } from "react";
import { ChipGroup } from "@/components/ui/ChipGroup";
import { EmptyStateCard } from "@/components/ui/EmptyStateCard";
import { HeroReveal } from "@/components/ui/HeroReveal";
import { LivingField } from "@/components/ui/LivingField";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useLocalDay } from "@/hooks/useLocalDay";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { type AgendaEvent, useEvents } from "../api";
import { startOfWeek } from "../format";
import { formatDayLong, formatMonthYear, formatWeekRange, isSameDay, isSameMonth } from "../labels";
import { AgendaSkeleton } from "./AgendaSkeleton";
import { DayView } from "./DayView";
import { EventEditSheet } from "./EventEditSheet";
import { EventFab } from "./EventFab";
import { ListView } from "./ListView";
import { MonthView } from "./MonthView";
import { WeekView } from "./WeekView";

type ViewMode = "lista" | "dia" | "semana" | "mes";

const VIEW_OPTIONS = [
  { value: "lista", label: "Lista" },
  { value: "dia", label: "Día" },
  { value: "semana", label: "Semana" },
  { value: "mes", label: "Mes" },
] as const satisfies readonly { value: ViewMode; label: string }[];

// La grilla de 7 columnas es el patrón equivocado en un teléfono (celdas
// ilegibles bajo ~360px: ninguna app líder la muestra en vertical). En mobile
// la Agenda vive en Lista/Día; "Semana" queda como vista desktop-only.
const DESKTOP_QUERY = "(min-width: 768px)";

const NAV_BUTTON =
  "inline-flex h-11 w-11 items-center justify-center rounded-full border border-[var(--color-border)] text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:border-[var(--color-ink)] hover:text-[var(--color-ink)]";

/**
 * Vista **Agenda** — Lista / Día / Semana con grilla horaria (mockup
 * screen-reminders). Fondo vivo `LivingField variant="paper"` (calmo, casi
 * quieto, sin cursor). FAB redondo "+" para crear eventos. Conecta a
 * `GET /v1/events` (mock) vía `useEvents` y resuelve los 4 estados.
 *
 * `now` sale de `useLocalDay`: fijo dentro del día y al día nuevo si la pestaña
 * queda abierta pasada la medianoche. Si el foco (`anchor`) estaba en «hoy»
 * cuando cambia el día, lo sigue (`followToday`).
 */
export function AgendaView() {
  const activeMode = useActiveMode();
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const now = useLocalDay();
  const [view, setView] = useState<ViewMode>("lista");
  const [anchor, setAnchor] = useState<Date>(now);
  // Cambio de día con la pestaña abierta: se ajusta el foco en el mismo render,
  // sin un efecto que pinte primero el día viejo. `useLocalDay` solo cambia de
  // referencia cuando cambia el día.
  const [prevNow, setPrevNow] = useState(now);
  if (prevNow !== now) {
    setPrevNow(now);
    setAnchor(followToday(anchor, prevNow, now));
  }
  // Evento en edición (tap-para-editar); `null` = sheet cerrado.
  const [editing, setEditing] = useState<AgendaEvent | null>(null);

  const { data, isPending, isError, refetch, isFetching } = useEvents();

  // "Semana" solo existe en desktop. En mobile se oculta del switcher y, si
  // quedó seteada al venir de un viewport ancho, cae a Lista para no renderizar
  // la grilla de 7 columnas en pantalla angosta.
  const viewOptions = isDesktop
    ? VIEW_OPTIONS
    : VIEW_OPTIONS.filter((opt) => opt.value !== "semana");
  const effectiveView: ViewMode = !isDesktop && view === "semana" ? "lista" : view;

  const shift = (direction: -1 | 1) => {
    setAnchor((prev) => {
      const next = new Date(prev);
      if (effectiveView === "mes") {
        next.setMonth(next.getMonth() + direction);
      } else {
        next.setDate(next.getDate() + direction * (effectiveView === "dia" ? 1 : 7));
      }
      return next;
    });
  };

  // Ancla la vista a `now` y no a la hora del momento: si el reloj todavía no
  // se enteró del día nuevo, «Hoy» lleva al mismo día que se resalta como hoy.
  const goToNow = () => setAnchor(now);

  // Etiqueta de la unidad navegable (para los aria-label de prev/next).
  const unitLabel = effectiveView === "dia" ? "Día" : effectiveView === "mes" ? "Mes" : "Semana";

  // La lista ya no es solo de esta semana: sigue con lo que viene («Más
  // adelante»). Por eso arriba va la fecha de hoy y no el rango de la semana.
  const periodLabel =
    effectiveView === "lista"
      ? formatDayLong(now)
      : effectiveView === "dia"
        ? formatDayLong(anchor)
        : effectiveView === "mes"
          ? formatMonthYear(anchor)
          : formatWeekRange(startOfWeek(anchor));

  const onNow =
    effectiveView === "dia"
      ? isSameDay(anchor, now)
      : effectiveView === "mes"
        ? isSameMonth(anchor, now)
        : isSameDay(startOfWeek(anchor), startOfWeek(now));

  // Fill (AA-safe) del modo activo para el FAB con el "+" blanco.
  const fabFill = MODE_BY_ID[activeMode].fillVar;

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo calmo, sin cursor — especificado en el mockup para Agenda */}
      <LivingField variant="paper" modeId={activeMode} />

      <HeroReveal className="mx-auto flex w-full max-w-[calc(var(--col)+3rem)] flex-1 flex-col gap-6 px-6 pb-24 pt-10">
        <header data-hero-reveal className="flex flex-col gap-4">
          {/* Título grande + período. En el celular el selector de vistas baja a
              su propio renglón: al lado del título no entraba y «Mes» quedaba
              cortado contra el borde. */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-3">
            <div>
              <h1 className="text-title text-[var(--color-ink-deep)]">Agenda</h1>
              <p className="text-body text-[var(--color-ink-soft)] mt-1">{periodLabel}</p>
            </div>
            {/* ChipGroup de vistas */}
            <ChipGroup
              ariaLabel="Vista de agenda"
              options={viewOptions}
              value={effectiveView}
              onChange={(v) => {
                setView(v);
                // Al cambiar a lista, volver a la semana actual
                if (v === "lista") goToNow();
              }}
            />
          </div>

          {/* Navegación anterior / hoy / siguiente (oculta en lista) */}
          {effectiveView !== "lista" && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => shift(-1)}
                aria-label={`${unitLabel} anterior`}
                className={NAV_BUTTON}
              >
                <span aria-hidden>‹</span>
              </button>
              <button
                type="button"
                onClick={goToNow}
                disabled={onNow}
                className={cn(
                  "text-button rounded-[var(--radius-pill)] px-4 py-2 text-[var(--color-ink-soft)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:text-[var(--color-ink)]",
                  "disabled:opacity-40 disabled:hover:text-[var(--color-ink-soft)]",
                )}
              >
                Hoy
              </button>
              <button
                type="button"
                onClick={() => shift(1)}
                aria-label={`${unitLabel} siguiente`}
                className={NAV_BUTTON}
              >
                <span aria-hidden>›</span>
              </button>
            </div>
          )}
        </header>

        {/* Contenido principal: 4 estados */}
        <div data-hero-reveal>
          {isPending ? (
            <AgendaSkeleton />
          ) : isError ? (
            <EmptyStateCard
              title="No pudimos traer tu agenda"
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
          ) : (
            // La agenda cargada vive en una card del nivel 2 (superficie y
            // sombra, sin borde) apoyada sobre el panel.
            <div className="rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-4 py-4 elev-2">
              {effectiveView === "lista" ? (
                <ListView events={data} now={now} onEventClick={setEditing} />
              ) : effectiveView === "dia" ? (
                <DayView events={data} day={anchor} now={now} onEventClick={setEditing} />
              ) : effectiveView === "mes" ? (
                <MonthView
                  events={data}
                  anchor={anchor}
                  now={now}
                  onSelectDay={(day) => {
                    setAnchor(day);
                    setView("dia");
                  }}
                />
              ) : (
                <WeekView events={data} anchor={anchor} now={now} onEventClick={setEditing} />
              )}
            </div>
          )}
        </div>
      </HeroReveal>

      {/* FAB flotante */}
      <EventFab fillVar={fabFill} activeMode={activeMode} />

      {/* Sheet de edición (tap-para-editar): se abre al tocar un evento. */}
      <EventEditSheet event={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
