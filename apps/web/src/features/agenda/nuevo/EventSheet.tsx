"use client";

import { useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { ApiError } from "@ynara/core/api";
import {
  type AgendaEvent,
  EVENT_TIMEOUT_MS,
  type EventPatch,
  fetchEventById,
  isOccurrenceNotFoundError,
  useCreateEvent,
  useDeleteEventById,
  useMoveOccurrence,
  usePatchEventById,
} from "@ynara/core/features/agenda";
import { EVENT_READ_ONLY_COPY, isEventReadOnlyError } from "@ynara/core/features/integrations";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { afterDialogs } from "@/components/kit/afterDialogs";
import { Button } from "@/components/kit/Button";
import { Chip } from "@/components/kit/Chip";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { Menu, type MenuEntry } from "@/components/kit/Menu";
import { Row, RowList } from "@/components/kit/Row";
import { Disclosure } from "@/components/kit/Tabs";
import { useToast } from "@/components/kit/ToastStack";
import { useReturnFocus } from "@/components/kit/useReturnFocus";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useMe } from "@/features/profile/api";
import { useWillNotify } from "@/features/push/useWillNotify";
import { cn } from "@/lib/cn";
import { type DayEvent, isGoogleEvent, isSpanning } from "./day";
import { EventForm, type EventValues, localZone, toEventCreate } from "./EventForm";
import {
  aroundEvent,
  canSkip,
  eventCountdown,
  eventLength,
  eventRepeats,
  eventWhen,
  freeLabel,
  hasDate,
  isOnlyDate,
  isRule,
  keepSkips,
  nextDates,
  skipLine,
} from "./eventView";
import { downloadIcs, toText } from "./ics";
import { refocus } from "./refocus";
import { inTurn, NOT_UNDONE, undoMove, undoSkip } from "./seriesDates";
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
  /** Con qué abre: leerlo, o directo a una de sus acciones (el menú de una fila). */
  start?: EventSheetView;
  now: Date;
  /** Lo de ese día y lo que se cruza (`eventsNear`), o `null` si todavía no se sabe. */
  day?: readonly DayEvent[] | null;
  onClose: () => void;
  /** Borrar con deshacer (la ventana la maneja quien abre la hoja). */
  onDelete: (event: DayEvent) => void;
  /** Los que se están borrando: no cuentan como choque. */
  hidden?: ReadonlySet<string>;
};

export type EventSheetView = "read" | "edit" | "move" | "copy" | "delete";
type View = EventSheetView;

const TITLES: Record<Exclude<View, "read">, string> = {
  edit: "Editar evento",
  move: "Mover evento",
  copy: "Duplicar evento",
  delete: "Borrar evento",
};

const SAVE_FAILED = "No pude guardarlo. Probá de nuevo en un rato.";
const SKIP_FAILED = "No pude borrar esa fecha. Probá de nuevo en un rato.";
const COPY_FAILED = "No pude agendarlo. Probá de nuevo en un rato.";

/** Sin respuesta (`TypeError`) el cambio pudo haber entrado: no se dice que falló. */
const saveFailed = (error: unknown) =>
  error instanceof TypeError ? "No sé si se guardó. Fijate en la agenda." : SAVE_FAILED;
const skipFailed = (error: unknown) =>
  error instanceof TypeError ? "No sé si se borró. Fijate en la agenda." : SKIP_FAILED;

class RuleChangedError extends Error {}
function undoFailed(error: unknown): string {
  if (error instanceof RuleChangedError) {
    return "No pude deshacerlo: la repetición cambió después.";
  }
  return error instanceof TypeError ? NOT_UNDONE.unknown : NOT_UNDONE.no;
}

const ONLY_DATE =
  "Es la única fecha que le queda a la serie. Para moverla, en «Editar» poné que se repita «Nunca».";
class OnlyDateError extends Error {}

/** Por qué no se pudo mover una sola fecha. */
function moveFailed(error: unknown): string {
  if (error instanceof OnlyDateError) return ONLY_DATE;
  if (isEventReadOnlyError(error)) return EVENT_READ_ONLY_COPY;
  // También responde esto si la repetición es de las que el backend no sabe leer.
  if (isOccurrenceNotFoundError(error)) {
    return "No pude mover solo esta fecha: ya no está en la serie, o su repetición no lo permite. Fijate en la agenda.";
  }
  if (error instanceof ApiError && error.status === 422) {
    return "Esta serie ya tiene demasiadas fechas cambiadas. No entra otra.";
  }
  if (error instanceof TypeError) return "No sé si se movió. Fijate en la agenda.";
  return SAVE_FAILED;
}

/** La anticipación del aviso si la persona no la cambió (`event_alerts.py`). */
const LEAD_DEFAULT = 10;

const valuesOf = (event: DayEvent): EventValues => ({
  title: event.title,
  start: event.start,
  mins: event.master.duration_min,
  allDay: event.allDay,
  mode: event.mode,
  location: event.location,
  recurrence: event.master.recurrence?.length ? event.master.recurrence : null,
  notes: event.master.notes ?? null,
  url: event.master.meeting_url ?? null,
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
  if (v.notes !== (master.notes ?? null)) {
    patch.notes = v.notes;
    undo.notes = master.notes ?? null;
  }
  if (v.url !== (master.meeting_url ?? null)) {
    patch.meeting_url = v.url;
    undo.meeting_url = master.meeting_url ?? null;
  }
  const lines = master.recurrence?.length ? master.recurrence : null;
  if (v.recurrence?.join("\n") !== lines?.join("\n")) {
    patch.recurrence = v.recurrence;
    undo.recurrence = lines;
    // Sin huso no hay repetición; el que ya tiene no se toca.
    if (v.recurrence && !master.time_zone) patch.time_zone = localZone();
    // Al dejar de repetirse queda la fecha que se ve, no la primera de la serie.
    if (!v.recurrence) {
      // (De día completo, su medianoche en el huso del evento, no en el de acá.)
      patch.start_at = isoLocal(event.at);
      undo.start_at = master.start_at;
    }
  }
  return { patch, undo };
}

/**
 * La hoja de un evento. Abre en lectura (DESIGN.md §7.7.3): la portada en el tinte de su
 * modo con cuándo es y cuánto falta, qué tiene alrededor ese día, cada cuánto se repite y si
 * avisa. Un toque lo edita, lo mueve o lo duplica ahí mismo. Una serie se edita entera, sin
 * tocar la fecha, y se mueve de a una fecha; un evento de Google es de solo lectura
 * (ADR-041 D4).
 */
export function EventSheet({
  event: open,
  start: firstView = "read",
  now,
  day = null,
  onClose,
  onDelete,
  hidden,
}: Props) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { fillField } = useFrameActions();
  const patchEvent = usePatchEventById({ timeoutMs: EVENT_TIMEOUT_MS, repeatable: true });
  const createEvent = useCreateEvent();
  const removeEvent = useDeleteEventById();
  const moveOccurrence = useMoveOccurrence();
  const notifies = useWillNotify("notify_events");
  const me = useMe({ enabled: notifies });
  const lead = me.data?.preferences.notify_events_lead_min ?? LEAD_DEFAULT;
  // Al cerrar, la hoja sale con lo último que mostró (no se vacía en la salida).
  const [prev, setPrev] = useState(open);
  const [last, setLast] = useState({ event: open, day });
  const [view, setView] = useState<View>(firstView);
  // De qué vista se vuelve a la lectura: el foco va al botón que la abrió.
  const [from, setFrom] = useState<View>("edit");
  const [backRef, armBack] = useReturnFocus<HTMLButtonElement>();
  if (open !== prev) {
    setPrev(open);
    // Cada apertura arranca en su vista; un refetch con la hoja abierta no la saca de editar.
    if (open && open.key !== prev?.key) setView(firstView);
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
  const settle = async <T,>(
    work: () => Promise<T>,
    failed: string | ((error: unknown) => string),
  ): Promise<T | null> => {
    const mine = opening.current;
    const same = () => mine !== null && opening.current === mine;
    try {
      const result = await work();
      if (same()) onClose();
      return result;
    } catch (error) {
      // Con la hoja a la vista lo dice el formulario, que conserva lo escrito.
      if (same()) throw error;
      toast(typeof failed === "string" ? failed : failed(error), { variant: "error" });
      return null;
    }
  };

  /** La fila sigue ahí hasta que llega la agenda sin esa fecha: recién ahí se mueve el foco. */
  const refocusLater = () =>
    queryClient
      .invalidateQueries({ queryKey: qk.agenda.all() }, { cancelRefetch: false })
      .then(() => refocus());

  /** Los eventos que se están guardando, una vez por cada guardado. */
  const [held, setHeld] = useState<readonly string[]>([]);
  /**
   * Lee y guarda un evento, en fila con lo demás del mismo. Mientras tanto no se manda otro
   * desde el formulario; los demás eventos siguen.
   */
  const hold = async <T,>(id: string, work: () => Promise<T>): Promise<T> => {
    setHeld((ids) => [...ids, id]);
    try {
      return await inTurn(id, work);
    } catch (error) {
      // Si se cortó la red pudo haber entrado: la agenda se vuelve a pedir igual.
      refresh(id);
      throw error;
    } finally {
      setHeld((ids) => ids.filter((_, i) => i !== ids.indexOf(id)));
    }
  };
  const refresh = (id: string) => {
    void queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    void queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
  };
  /** Una fecha salteada, para devolverla a su serie. */
  const skippedDate = (id: string, line: string | undefined, at: Date) => ({
    id,
    line,
    at,
    save: (recurrence: string[]) => patchEvent.mutateAsync({ id, patch: { recurrence } }),
  });
  const busy = event !== null && held.includes(event.id);

  const readOnly = event ? isGoogleEvent(event.master) : false;
  const whole = event ? isSpanning(event) : false;

  // En una serie, «Mover» cambia solo la fecha que se ve.
  const oneDate = view === "move" && event?.recurring === true;
  // Mira las fechas de la serie: una vez, y solo para borrar o mover una.
  const cut = useMemo(() => {
    if ((view !== "delete" && !oneDate) || !event) return null;
    return { only: isOnlyDate(event), one: canSkip(event) };
  }, [view, oneDate, event]);

  const save = async (v: EventValues) => {
    if (!event) return;
    const { patch, undo } = changes(event, v);
    if (Object.keys(patch).length === 0) {
      back();
      return;
    }
    const { id } = event;
    const before = event.master.recurrence ?? [];
    const saved = await settle(
      () =>
        hold(id, async () => {
          if (patch.recurrence === undefined) return patchEvent.mutateAsync({ id, patch });
          const current = await currentEvent(id);
          const lines = current.recurrence ?? [];
          if (ruleOf(lines) !== ruleOf(patch.recurrence ?? [])) {
            // Se deshace hacia lo guardado ahora: la hoja puede ser de antes de otro cambio.
            undo.recurrence = lines.length ? lines : null;
            if (undo.start_at) undo.start_at = current.start_at;
          } else if (undo.recurrence) {
            // Ya había entrado (se cortó la red y se guarda de nuevo): lo de antes es la hoja.
            undo.recurrence = keepSkips(undo.recurrence, before, lines);
          }
          if (!patch.recurrence) return patchEvent.mutateAsync({ id, patch });
          const recurrence = keepSkips(patch.recurrence, before, lines);
          return patchEvent.mutateAsync({ id, patch: { ...patch, recurrence } });
        }),
      saveFailed,
    );
    if (!saved) return;
    const undoSave = async () => {
      try {
        await hold(id, async () => {
          if (undo.recurrence === undefined && undo.start_at === undefined) {
            return patchEvent.mutateAsync({ id, patch: undo });
          }
          const left = saved.recurrence ?? [];
          const lines = (await currentEvent(id)).recurrence ?? [];
          // Con otra repetición encima, volver a la de antes se llevaría fechas.
          if (ruleOf(lines) !== ruleOf(left)) throw new RuleChangedError();
          // Las fechas que se saltearon o se devolvieron después quedan así.
          const recurrence = undo.recurrence && keepSkips(undo.recurrence, left, lines);
          return patchEvent.mutateAsync({ id, patch: recurrence ? { ...undo, recurrence } : undo });
        });
      } catch (error) {
        toast(undoFailed(error), {
          variant: "error",
          // Deshecho el cambio de arriba, este ya se puede.
          ...(error instanceof RuleChangedError
            ? { action: { label: "Deshacer", run: undoSave } }
            : {}),
        });
      }
    };
    toast(
      patch.start_at && !undo.recurrence ? `Quedó para ${formatWhen(v.start, now)}.` : "Guardado.",
      { action: { label: "Deshacer", run: undoSave } },
    );
  };

  const copy = async (v: EventValues) => {
    const created = await settle(() => createEvent.mutateAsync(toEventCreate(v)), COPY_FAILED);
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

  /** Pasa la fecha que se ve a un evento suelto; las demás de la serie quedan. */
  const moveDate = async (v: EventValues) => {
    if (!event) return;
    const { id, at, master } = event;
    const resized = v.mins !== master.duration_min;
    if (!resized && v.start.getTime() === event.start.getTime()) {
      back();
      return;
    }
    const move = {
      occurrence_start: at.toISOString(),
      start_at: isoLocal(v.start),
      ...(resized ? { duration_min: v.mins } : {}),
    };
    const moved = await settle(
      () =>
        hold(id, async () => {
          // Sobre lo que hay ahora: la hoja puede ser de antes de saltear las otras.
          const series = await currentEvent(id);
          if (hasDate(series, at) && isOnlyDate({ ...event, master: series })) {
            throw new OnlyDateError();
          }
          return moveOccurrence.mutateAsync({ id, move });
        }),
      moveFailed,
    );
    if (!moved) return;
    const { series, event: loose } = moved;
    const skipped = skippedDate(id, series.recurrence?.at(-1), at);
    void refocusLater();
    toast(`Solo esa fecha quedó para ${formatWhen(v.start, now)}.`, {
      action: {
        label: "Deshacer",
        run: async () => {
          const failed = await hold(id, () =>
            hold(loose.id, () => undoMove(skipped, loose, () => removeEvent.mutateAsync(loose.id))),
          );
          refresh(id);
          if (failed) toast(failed, { variant: "error" });
        },
      },
    });
  };

  /** Saltea solo la fecha que se ve; las demás de la serie quedan. */
  const [skippingId, setSkippingId] = useState<string | null>(null);
  const skipping = event !== null && skippingId === event.id;
  const skipDate = async () => {
    if (!event || skipping) return;
    const { id, at } = event;
    const line = skipLine(event);
    setSkippingId(id);
    const saved = await settle(
      () =>
        hold(id, async () => {
          // Sobre lo que hay ahora: la hoja puede ser de antes de saltear otra fecha.
          const lines = (await currentEvent(id)).recurrence ?? [];
          if (!lines.length) throw new Error("ya no se repite");
          const recurrence = lines.includes(line) ? lines : [...lines, line];
          if (isOnlyDate({ ...event, master: { ...event.master, recurrence: lines } })) {
            return "only" as const;
          }
          return patchEvent.mutateAsync({ id, patch: { recurrence } });
        }),
      skipFailed,
    )
      .catch((error: unknown) => {
        toast(skipFailed(error), { variant: "error" });
        return null;
      })
      .finally(() => setSkippingId((current) => (current === id ? null : current)));
    if (!saved) return;
    if (saved === "only") {
      // No le queda otra: salteada, el evento seguiría guardado sin verse nunca.
      onDelete(event);
      return;
    }
    void refocusLater();
    toast(`Borré solo ${relativeDay(event.start, now).replace(/^(?!el )/, "el de ")}.`, {
      action: {
        label: "Deshacer",
        run: async () => {
          const failed = await hold(id, () => undoSkip(skippedDate(id, line, at)));
          refresh(id);
          if (failed) toast(failed, { variant: "error" });
        },
      },
    });
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copiado.");
    } catch {
      toast("No pude copiarlo. Probá de nuevo.", { variant: "error" });
    }
  };
  const takeOut: MenuEntry[] = event
    ? [
        {
          label: "Copiar como texto",
          icon: "copiar",
          onSelect: () => void copyText(toText(event, now)),
        },
        ...(event.location
          ? [
              {
                label: "Copiar la dirección",
                icon: "copiar" as const,
                onSelect: () => void copyText(event.location ?? ""),
              },
            ]
          : []),
        {
          label: "Descargar para otro calendario",
          icon: "descargar",
          onSelect: () => downloadIcs(event, now),
        },
      ]
    : [];

  /** Deja el pedido escrito en el campo global, sin mandarlo. */
  const prepare = () => {
    if (!event) return;
    const when = event.allDay ? relativeDay(event.start, now) : formatWhen(event.start, now);
    onClose();
    afterDialogs(() => fillField(`Ayudame a preparar «${event.title}», ${when}. `));
  };

  // El backend ya lo valida; un enlace que no es de la web nunca llega a un `href`.
  const link = /^https?:\/\//i.test(event?.master.meeting_url ?? "")
    ? event?.master.meeting_url
    : null;
  const reading = view === "read";
  const countdown = event ? eventCountdown(event, now) : null;
  const facts = event
    ? [event.mode ? MODE_BY_ID[event.mode].label : null, event.location, eventLength(event)]
    : [];

  return (
    <DragSheet
      open={open !== null}
      onClose={onClose}
      title={
        !event
          ? ""
          : view === "read"
            ? event.title
            : oneDate
              ? "Mover solo esta fecha"
              : TITLES[view]
      }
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
            <Button variant="primary" onClick={onClose}>
              Listo
            </Button>
          ) : (
            <>
              <Button
                ref={from === "delete" ? backRef : undefined}
                variant="quiet"
                className="y-agenda-delete"
                onClick={() => (event.recurring ? go("delete") : onDelete(event))}
              >
                Borrar
              </Button>
              <Button
                ref={from === "edit" ? backRef : undefined}
                variant="primary"
                onClick={() => go("edit")}
              >
                Editar
              </Button>
            </>
          )
        ) : null
      }
    >
      {!event ? null : view === "read" ? (
        <>
          <div className="y-chips">
            {link ? (
              <a className="y-chip" href={link} target="_blank" rel="noopener noreferrer">
                Entrar a la reunión
              </a>
            ) : null}
            {readOnly || whole ? null : (
              <button
                ref={from === "move" ? backRef : undefined}
                type="button"
                className="y-chip"
                onClick={() => go("move")}
              >
                <KitIcon name="agenda" size={16} />
                Mover
              </button>
            )}
            {readOnly || whole || event.recurring ? null : (
              <button
                ref={from === "copy" ? backRef : undefined}
                type="button"
                className="y-chip"
                onClick={() => go("copy")}
              >
                <KitIcon name="copiar" size={16} />
                Duplicar
              </button>
            )}
            {!readOnly && event.start > now ? (
              <Chip onClick={prepare}>
                <KitIcon name="dialogo" size={16} />
                Prepararme
              </Chip>
            ) : null}
            <Menu
              label="Copiar o descargar"
              items={takeOut}
              trigger={(props) => (
                <button {...props} type="button" className="y-chip">
                  <KitIcon name="copiar" size={16} />
                  Copiar o descargar
                </button>
              )}
            />
          </div>
          {event.master.notes ? (
            <section className="y-agenda-own-notes">
              <h3>Notas</h3>
              <p>{event.master.notes}</p>
            </section>
          ) : null}
          {shownDay && !whole ? <DayAround event={event} day={shownDay} /> : null}
          <EventNotes
            key={event.key}
            event={event}
            now={now}
            lead={
              // Más cerca que eso el aviso ya salió o está por salir: no se promete.
              notifies && !whole && event.start.getTime() - now.getTime() > (lead + 1) * MIN_MS
                ? lead
                : null
            }
            google={readOnly}
          />
        </>
      ) : cut && oneDate && (cut.only || !cut.one) ? (
        <CannotMove onBack={back}>
          {cut.only
            ? ONLY_DATE
            : "No entiendo cada cuánto se repite, así que no puedo mover una sola fecha."}
        </CannotMove>
      ) : cut && !oneDate ? (
        <>
          <RowList label="Qué borrar">
            {cut.one && !cut.only ? (
              <Row
                title="Solo esta fecha"
                sub={eventWhen(event, now)}
                disabled={skipping}
                onClick={() => void skipDate()}
              />
            ) : null}
            <Row
              title={cut.only ? "El evento entero" : "Toda la serie"}
              sub={cut.only ? "Es la única fecha que le queda." : eventRepeats(event, now)}
              disabled={skipping}
              onClick={() => onDelete(event)}
            />
          </RowList>
          <div className="y-agenda-form-foot">
            <Button onClick={back}>Cancelar</Button>
          </div>
        </>
      ) : (
        <EventForm
          key={view}
          initial={
            view === "copy"
              ? { ...valuesOf(event), start: sameTimeNextWeek(event.start) }
              : oneDate
                ? { ...valuesOf(event), recurrence: null, url: null }
                : valuesOf(event)
          }
          now={now}
          existing={view === "copy" ? undefined : event.master}
          fixedWhen={
            view === "copy" || oneDate
              ? undefined
              : event.recurring
                ? "Los cambios van a todas las fechas de la serie."
                : whole
                  ? `${eventWhen(event, now)}.`
                  : undefined
          }
          onlyDate={oneDate ? event.key : undefined}
          focus={view === "edit" ? "title" : "when"}
          submit={view === "copy" ? "Agendar" : "Guardar"}
          busy={view !== "copy" && busy}
          failed={view === "copy" ? COPY_FAILED : oneDate ? moveFailed : saveFailed}
          hidden={hidden}
          onSubmit={view === "copy" ? copy : oneDate ? moveDate : save}
          onCancel={back}
        />
      )}
    </DragSheet>
  );
}

/** Por qué no se puede mover. El foco va a «Volver», que lo dice al lector de pantalla. */
function CannotMove({ children, onBack }: { children: ReactNode; onBack: () => void }) {
  const id = useId();
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backRef.current?.focus(), []);
  return (
    <>
      <p id={id}>{children}</p>
      <div className="y-agenda-form-foot">
        <Button ref={backRef} aria-describedby={id} onClick={onBack}>
          Volver
        </Button>
      </div>
    </>
  );
}

/** El evento como está guardado. Si no se puede leer, falló: todavía no salió ningún cambio. */
async function currentEvent(id: string): Promise<AgendaEvent> {
  const current = await fetchEventById(id).catch(() => null);
  if (!current) throw new Error("no se pudo leer el evento");
  return current;
}

/** La regla sola, sin las fechas salteadas ni sumadas. */
const ruleOf = (lines: readonly string[]) => lines.filter(isRule).join("\n");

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
  lead,
  google,
}: {
  event: DayEvent;
  now: Date;
  /** Cuántos minutos antes llega el aviso; `null` si no va a llegar. */
  lead: number | null;
  google: boolean;
}) {
  const repeats = eventRepeats(event, now);
  const dates = nextDates(event, now);
  if (!repeats && lead === null && !google) return null;
  return (
    <ul className="y-agenda-notes">
      {repeats ? (
        <li>
          <span>{repeats}</span>
          <Disclosure summary="Ver fechas">
            <ul className="y-agenda-dates">
              {dates.length ? (
                dates.map((d) => <li key={d.getTime()}>{capitalize(longDate(d))}</li>)
              ) : (
                <li>No quedan fechas en el próximo año.</li>
              )}
            </ul>
          </Disclosure>
        </li>
      ) : null}
      {lead !== null ? (
        <li>Te aviso {lead === 60 ? "una hora" : `unos ${lead} minutos`} antes.</li>
      ) : null}
      {google ? (
        <li>Viene de Google Calendar. Acá es de solo lectura: se cambia en Google.</li>
      ) : null}
    </ul>
  );
}
