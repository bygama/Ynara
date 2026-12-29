"use client";

import {
  type EventPatch,
  useCreateEvent,
  useDeleteEventById,
  usePatchEventById,
} from "@ynara/core/features/agenda";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { afterDialogs } from "@/components/kit/afterDialogs";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { useToast } from "@/components/kit/ToastStack";
import { useReturnFocus } from "@/components/kit/useReturnFocus";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useWillNotify } from "@/features/push/useWillNotify";
import { cn } from "@/lib/cn";
import { type DayEvent, isGoogleEvent, isSpanning } from "./day";
import { EventForm, type EventValues } from "./EventForm";
import {
  aroundEvent,
  eventCountdown,
  eventLength,
  eventRepeats,
  eventWhen,
  freeLabel,
  nextDates,
} from "./eventView";
import {
  addDays,
  capitalize,
  formatDuration,
  formatWhen,
  hhmm,
  isoLocal,
  longDate,
  MIN_MS,
  relativeDay,
} from "./time";

type Props = {
  event: DayEvent | null;
  now: Date;
  /** Lo de ese día y lo que se cruza (`eventsNear`), o `null` si todavía no se sabe. */
  day?: readonly DayEvent[] | null;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja quien abre la hoja). */
  onDelete: (event: DayEvent) => void;
};

type View = "read" | "edit" | "move" | "copy";

const TITLES: Record<Exclude<View, "read">, string> = {
  edit: "Editar evento",
  move: "Mover evento",
  copy: "Duplicar evento",
};

const SAVE_FAILED = "No pude guardarlo. Probá de nuevo en un rato.";
const COPY_FAILED = "No pude agendarlo. Probá de nuevo en un rato.";

/** El aviso sale unos 10 minutos antes (`event_alerts.py`): más cerca, ya no se promete. */
const ALERT_MS = 11 * MIN_MS;

const valuesOf = (event: DayEvent): EventValues => ({
  title: event.title,
  start: event.start,
  mins: event.master.duration_min,
  mode: event.mode,
  location: event.location,
});

/** Solo lo que cambió, y lo mismo al revés para «Deshacer». */
function changes(event: DayEvent, v: EventValues): { patch: EventPatch; undo: EventPatch } {
  const { master } = event;
  const patch: EventPatch = {};
  const undo: EventPatch = {};
  if (v.title !== event.title) {
    patch.title = v.title;
    undo.title = event.title;
  }
  if (v.start.getTime() !== event.start.getTime()) {
    patch.start_at = isoLocal(v.start);
    undo.start_at = master.start_at;
  }
  if (v.mins !== master.duration_min) {
    patch.duration_min = v.mins;
    undo.duration_min = master.duration_min;
  }
  if (v.mode !== event.mode) {
    patch.mode = v.mode;
    undo.mode = event.mode;
  }
  if (v.location !== event.location) {
    patch.location = v.location;
    undo.location = event.location;
  }
  return { patch, undo };
}

/**
 * La hoja de un evento. Abre en lectura (DESIGN.md §7.7.3): la portada en el tinte de su
 * modo con cuándo es y cuánto falta, qué tiene alrededor ese día, cada cuánto se repite y si
 * avisa. Un toque lo edita, lo mueve o lo duplica ahí mismo. Una serie se edita entera, sin
 * tocar la fecha; un evento de Google es de solo lectura (ADR-041 D4).
 */
export function EventSheet({ event: open, now, day = null, onClose, onDelete }: Props) {
  const toast = useToast();
  const { fillField } = useFrameActions();
  const patchEvent = usePatchEventById();
  const createEvent = useCreateEvent();
  const removeEvent = useDeleteEventById();
  const notifies = useWillNotify("notify_events");
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [prev, setPrev] = useState(open);
  const [last, setLast] = useState({ event: open, day });
  const [view, setView] = useState<View>("read");
  // De qué vista se vuelve a la lectura: el foco va al botón que la abrió.
  const [from, setFrom] = useState<View>("edit");
  const [backRef, armBack] = useReturnFocus<HTMLButtonElement>();
  if (open !== prev) {
    setPrev(open);
    // Cada apertura arranca en lectura; un refetch con la hoja abierta no la saca de editar.
    if (open && open.key !== prev?.key) setView("read");
  }
  if (open && (open !== last.event || day !== last.day)) setLast({ event: open, day });
  const event = open ?? last.event;
  const shownDay = open ? day : last.day;
  const go = (next: View) => {
    setFrom(next);
    setView(next);
  };
  const back = () => {
    armBack();
    setView("read");
  };

  // Qué apertura es: un guardado lento no puede cerrar la hoja de otro evento.
  const openKey = open?.key ?? null;
  const opening = useRef<object | null>(null);
  useEffect(() => {
    opening.current = openKey === null ? null : {};
    return () => {
      opening.current = null;
    };
  }, [openKey]);
  /** Guarda y cierra. Si la hoja ya no es la misma, no la toca, y el fallo va en un aviso. */
  const settle = async <T,>(work: () => Promise<T>, failed: string): Promise<T | null> => {
    const mine = opening.current;
    const same = () => mine !== null && opening.current === mine;
    try {
      const result = await work();
      if (same()) onClose();
      return result;
    } catch (error) {
      // Con la hoja a la vista lo dice el formulario, que conserva lo escrito.
      if (same()) throw error;
      toast(failed, { variant: "error" });
      return null;
    }
  };

  const readOnly = event ? isGoogleEvent(event.master) : false;
  const whole = event ? isSpanning(event) : false;

  const save = async (v: EventValues) => {
    if (!event) return;
    const { patch, undo } = changes(event, v);
    if (Object.keys(patch).length === 0) {
      back();
      return;
    }
    const { id } = event;
    const saved = await settle(() => patchEvent.mutateAsync({ id, patch }), SAVE_FAILED);
    if (!saved) return;
    toast(patch.start_at ? `Quedó para ${formatWhen(v.start, now)}.` : "Guardado.", {
      action: {
        label: "Deshacer",
        run: () =>
          patchEvent.mutate(
            { id, patch: undo },
            { onError: () => toast("No pude deshacerlo.", { variant: "error" }) },
          ),
      },
    });
  };

  const copy = async (v: EventValues) => {
    const created = await settle(
      () =>
        createEvent.mutateAsync({
          title: v.title,
          start_at: isoLocal(v.start),
          duration_min: v.mins,
          mode: v.mode,
          ...(v.location ? { location: v.location } : {}),
        }),
      COPY_FAILED,
    );
    if (!created) return;
    toast(`Agendado ${formatWhen(v.start, now)}.`, {
      action: {
        label: "Deshacer",
        run: () =>
          removeEvent.mutate(created.id, {
            onError: () => toast("No pude deshacerlo.", { variant: "error" }),
          }),
      },
    });
  };

  /** Deja el pedido escrito en el campo global, sin mandarlo. */
  const prepare = () => {
    if (!event) return;
    const when = event.allDay ? relativeDay(event.start, now) : formatWhen(event.start, now);
    onClose();
    afterDialogs(() => fillField(`Ayudame a preparar «${event.title}», ${when}. `));
  };

  const reading = view === "read";
  const countdown = event ? eventCountdown(event, now) : null;
  const facts = event
    ? [event.mode ? MODE_BY_ID[event.mode].label : null, event.location, eventLength(event)]
    : [];

  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title={!event ? "" : view === "read" ? event.title : TITLES[view]}
      eyebrow={reading ? facts.filter(Boolean).join(" · ") : undefined}
      cover={
        event && reading
          ? {
              surface: "marca",
              tint: `var(--tint-${event.mode ?? "memoria"})`,
              top: (
                <span className="y-agenda-ev-when">
                  <span>{eventWhen(event, now)}</span>
                  {countdown ? <span>{countdown}</span> : null}
                </span>
              ),
            }
          : undefined
      }
      className="y-agenda-sheet"
      footer={
        event && reading ? (
          readOnly ? (
            <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
              Listo
            </button>
          ) : (
            <>
              <button
                type="button"
                className="y-btn y-btn-quiet y-agenda-delete"
                onClick={() => onDelete(event)}
              >
                {event.recurring ? "Borrar la serie" : "Borrar"}
              </button>
              <button
                ref={from === "edit" ? backRef : undefined}
                type="button"
                className="y-btn y-btn-primary"
                onClick={() => go("edit")}
              >
                Editar
              </button>
            </>
          )
        ) : null
      }
    >
      {!event ? null : view === "read" ? (
        <>
          {readOnly ? null : (
            <div className="y-chips">
              {event.recurring || whole ? null : (
                <>
                  <button
                    ref={from === "move" ? backRef : undefined}
                    type="button"
                    className="y-chip"
                    onClick={() => go("move")}
                  >
                    <KitIcon name="agenda" size={16} />
                    Mover
                  </button>
                  <button
                    ref={from === "copy" ? backRef : undefined}
                    type="button"
                    className="y-chip"
                    onClick={() => go("copy")}
                  >
                    <KitIcon name="copiar" size={16} />
                    Duplicar
                  </button>
                </>
              )}
              {event.start > now ? (
                <button type="button" className="y-chip" onClick={prepare}>
                  <KitIcon name="dialogo" size={16} />
                  Prepararme
                </button>
              ) : null}
            </div>
          )}
          {shownDay && !whole ? <DayAround event={event} day={shownDay} /> : null}
          <EventNotes
            key={event.key}
            event={event}
            now={now}
            notifies={notifies && !whole && event.start.getTime() - now.getTime() > ALERT_MS}
            google={readOnly}
          />
        </>
      ) : (
        <EventForm
          key={view}
          initial={
            view === "copy"
              ? { ...valuesOf(event), start: sameTimeNextWeek(event.start) }
              : valuesOf(event)
          }
          now={now}
          existing={view !== "copy"}
          fixedWhen={
            view === "copy"
              ? undefined
              : event.recurring
                ? "Los cambios van a todas las fechas de la serie."
                : whole
                  ? `${eventWhen(event, now)}.`
                  : undefined
          }
          focus={view === "edit" ? "title" : "when"}
          submit={view === "copy" ? "Agendar" : "Guardar"}
          busy={patchEvent.isPending || createEvent.isPending}
          failed={view === "copy" ? COPY_FAILED : SAVE_FAILED}
          onSubmit={view === "copy" ? copy : save}
          onCancel={back}
        />
      )}
    </DragSheet>
  );
}

/** La misma hora, una semana después (con el día local: un cambio de hora no la corre). */
function sameTimeNextWeek(d: Date): Date {
  const next = addDays(d, 7);
  next.setHours(d.getHours(), d.getMinutes(), 0, 0);
  return next;
}

/** «Ese día»: lo de antes, este evento y lo de después, con los ratos libres. */
function DayAround({ event, day }: { event: DayEvent; day: readonly DayEvent[] }) {
  const { before, after, freeBefore, freeAfter, clash } = aroundEvent(day, event);
  const row = (e: DayEvent, here = false) => (
    <li
      key={e.key}
      className={cn(here && "is-here")}
      aria-current={here || undefined}
      style={{ "--c": e.mode ? `var(--m-${e.mode})` : undefined } as CSSProperties}
    >
      <time dateTime={e.start.toISOString()}>{hhmm(e.start)}</time>
      <i aria-hidden />
      <span>{e.title}</span>
    </li>
  );
  const gap = (mins: number, key: string) =>
    mins ? (
      <li key={key} className="is-free">
        <span>{freeLabel(mins)}</span>
      </li>
    ) : null;
  return (
    <section className="y-agenda-around">
      <h3>Ese día</h3>
      {clash ? (
        <p className="y-agenda-clash">
          Se pisa {formatDuration(clash.minutes)} con «{clash.event.title}».
        </p>
      ) : null}
      {before || after ? (
        <ol>
          {before ? row(before) : null}
          {gap(freeBefore, "antes")}
          {row(event, true)}
          {gap(freeAfter, "despues")}
          {after ? row(after) : null}
        </ol>
      ) : clash ? null : (
        <p>No tenés otro evento con hora.</p>
      )}
    </section>
  );
}

/** Lo que además hay que saber: cada cuánto se repite, si avisa y de dónde vino. */
function EventNotes({
  event,
  now,
  notifies,
  google,
}: {
  event: DayEvent;
  now: Date;
  notifies: boolean;
  google: boolean;
}) {
  const [open, setOpen] = useState(false);
  const repeats = eventRepeats(event, now);
  const dates = open ? nextDates(event, now) : [];
  if (!repeats && !notifies && !google) return null;
  return (
    <ul className="y-agenda-notes">
      {repeats ? (
        <li>
          <span>{repeats}</span>
          <button
            type="button"
            className="y-link-btn"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Ocultar fechas" : "Ver fechas"}
          </button>
          {open ? (
            <ul className="y-agenda-dates">
              {dates.length ? (
                dates.map((d) => <li key={d.getTime()}>{capitalize(longDate(d))}</li>)
              ) : (
                <li>No quedan fechas en el próximo año.</li>
              )}
            </ul>
          ) : null}
        </li>
      ) : null}
      {notifies ? <li>Te aviso unos 10 minutos antes.</li> : null}
      {google ? (
        <li>Viene de Google Calendar. Acá es de solo lectura: se cambia en Google.</li>
      ) : null}
    </ul>
  );
}
