"use client";

import type { CSSProperties } from "react";
import { AnimatedNumber } from "@/components/kit/AnimatedList";
import { BrandSurface } from "@/components/kit/BrandSurface";
import { ActionMenu, type MenuEntry } from "@/components/kit/Menu";
import type { StackCard } from "@/components/kit/StackCards";
import { cn } from "@/lib/cn";
import type { DayEvent } from "./day";
import type { EventSheetView } from "./EventSheet";
import { describeEvent } from "./eventView";
import { capitalize, countdown, dayDiff, formatWhen, MIN_MS } from "./time";

/** «G»: viene de Google Calendar. */
export function GoogleMark() {
  return (
    <span className="y-agenda-gmark">
      <span aria-hidden>G</span>
      <span className="sr-only">, de Google Calendar</span>
    </span>
  );
}

export type OpenEvent = (event: DayEvent, view?: EventSheetView) => void;

/** Las acciones de un evento, para su menú: las mismas que están en su hoja. */
export function eventActions(
  event: DayEvent,
  now: Date,
  open: OpenEvent,
  remove: (event: DayEvent) => void,
): MenuEntry[] {
  const { whole, google } = describeEvent(event, now);
  const look: MenuEntry = { label: "Ver", icon: "ojo", onSelect: () => open(event) };
  if (google) return [look];
  return [
    look,
    { label: "Editar", icon: "editar", onSelect: () => open(event, "edit") },
    ...(whole
      ? []
      : ([
          { label: "Mover", icon: "agenda", onSelect: () => open(event, "move") },
        ] satisfies MenuEntry[])),
    ...(whole || event.recurring
      ? []
      : ([
          { label: "Duplicar", icon: "copiar", onSelect: () => open(event, "copy") },
        ] satisfies MenuEntry[])),
    "separator",
    {
      label: "Borrar",
      icon: "borrar",
      danger: true,
      onSelect: () => (event.recurring ? open(event, "delete") : remove(event)),
    },
  ];
}

type Props = {
  event: DayEvent;
  now: Date;
  /** `min`, el renglón del mes; `row`, la fila del hilo; `card`, la ficha de «Lo próximo». */
  size: "min" | "row" | "card";
  onOpen: OpenEvent;
  /** Lo que ofrece con clic derecho o apretando largo. */
  actions?: MenuEntry[];
};

/** Un evento en una lista o una ficha. Las grillas de tiempo dibujan su propio bloque. */
export function EventItem({ event, now, size, onOpen, actions }: Props) {
  const view = describeEvent(event, now);
  const item =
    size === "card" ? (
      <BrandSurface
        as="button"
        type="button"
        className="y-hoy-next"
        // Sin modo, el tinte del modo activo. Igual en la pila desde 1320 px.
        style={
          event.mode ? ({ "--tint": `var(--tint-${event.mode})` } as CSSProperties) : undefined
        }
        onClick={() => onOpen(event)}
      >
        <span className="y-hoy-next-eyebrow">Lo próximo</span>
        <b className="y-hoy-count y-tnum">
          <Countdown at={event.start} now={now} />
        </b>
        <span className="y-hoy-next-title">{event.title}</span>
        <NextDetail event={event} now={now} />
      </BrandSurface>
    ) : size === "min" ? (
      <button
        type="button"
        className={cn("y-agenda-mo-ev", view.whole && "is-allday", view.past && "is-past")}
        style={view.style}
        tabIndex={-1}
        data-ev={event.id}
        data-mode={event.mode ?? undefined}
        onClick={() => onOpen(event)}
      >
        <i aria-hidden />
        <span>
          {event.title}
          {view.google ? <span className="sr-only">, de Google Calendar</span> : null}
        </span>
      </button>
    ) : (
      <button
        type="button"
        className="y-agenda-knot-btn"
        data-ev={event.id}
        onClick={() => onOpen(event)}
      >
        {view.whole ? (
          <span aria-hidden />
        ) : (
          <time dateTime={event.start.toISOString()}>{view.hour}</time>
        )}
        <i aria-hidden />
        <span className="y-agenda-what">
          <span className="y-agenda-knot-title">
            {event.title}
            {view.google ? <GoogleMark /> : null}
          </span>
          {view.detail ? <span>{view.detail}</span> : null}
        </span>
      </button>
    );
  return actions ? (
    <ActionMenu label={`Acciones de ${event.title}`} items={actions}>
      {item}
    </ActionMenu>
  ) : (
    item
  );
}

/** Hoy, la cuenta («en 45 min») cambia con movimiento; otro día, el cuándo no se mueve. */
function Countdown({ at, now }: { at: Date; now: Date }) {
  if (dayDiff(at, now) !== 0) return capitalize(countdown(at, now));
  return (
    <AnimatedNumber
      value={Math.round((at.getTime() - now.getTime()) / MIN_MS)}
      format={() => capitalize(countdown(at, now))}
    />
  );
}

/** La hora, si la cuenta no la dice, y el lugar. */
function NextDetail({ event, now }: { event: DayEvent; now: Date }) {
  const hour = dayDiff(event.start, now) === 0 ? describeEvent(event, now).hour : null;
  const text = [hour, event.location].filter(Boolean).join(" · ");
  return text ? <small>{text}</small> : null;
}

/** Un evento como carta de la pila. `next`: es «Lo próximo», con su cuenta regresiva. */
export function eventCard(event: DayEvent, now: Date, onOpen: OpenEvent, next = false): StackCard {
  const { hour } = describeEvent(event, now);
  const left = countdown(event.start, now);
  return {
    id: event.key,
    meta: next ? `Lo próximo · ${left}` : capitalize(formatWhen(event.start, now)),
    title: event.title,
    sub: [hour, event.location].filter(Boolean).join(" · "),
    onClick: () => onOpen(event),
    // En la franja de atrás, solo el cuándo: con «Lo próximo ·» el título no entraba.
    tabMeta: next ? capitalize(left) : undefined,
    tint: event.mode ? `var(--tint-${event.mode})` : undefined,
  };
}
