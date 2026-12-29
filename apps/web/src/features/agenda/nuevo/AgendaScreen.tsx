"use client";

import {
  type AgendaEvent,
  EVENTS_RANGE_LIMIT,
  useDeleteEventById,
} from "@ynara/core/features/agenda";
import { AUTO_MODE, type ReminderOut } from "@ynara/shared-schemas";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type CSSProperties,
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { ITEM_PARAMS } from "@/components/frame/links";
import { RailActions } from "@/components/frame/RailActions";
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { KitIcon } from "@/components/kit/KitIcon";
import { Segmented } from "@/components/kit/Segmented";
import { StackCards } from "@/components/kit/StackCards";
import { Trama } from "@/components/kit/Textures";
import { useToast } from "@/components/kit/ToastStack";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useStartChat } from "@/features/chat/useStartChat";
import { useWillNotify } from "@/features/push/useWillNotify";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useLocalDay } from "@/hooks/useLocalDay";
import { cn } from "@/lib/cn";
import "../agenda.css";
import { CalendarInvite, useCalendarInvite } from "./CalendarInvite";
import { useDayEvents, useDayReminders, useEventById } from "./data";
import {
  type DayEvent,
  daysAhead,
  isSpanning,
  longestFree,
  modeCounts,
  occurrenceToShow,
  onDay,
  plural,
  repeatsOn,
  timed,
} from "./day";
import { EventSheet } from "./EventSheet";
import { eventsNear } from "./eventView";
import { Hilo } from "./Hilo";
import { MonthGrid } from "./MonthGrid";
import { type EventDraft, NewEventSheet } from "./NewEventSheet";
import { parseWhen, titleFrom } from "./parseWhen";
import { ReminderSheet, useReminderSheet } from "./ReminderSheet";
import {
  addDays,
  capitalize,
  dayDiff,
  daysRange,
  formatWhen,
  hhmm,
  longDate,
  monthName,
  relativeDay,
  shortHour,
  startOfDay,
  weekdayName,
  weekdayShort,
} from "./time";
import { useDeferredDelete } from "./useDeferredDelete";
import { useNow } from "./useNow";
import {
  type AgendaView,
  agendaHref,
  parseView,
  shiftSel,
  showsToday,
  stepLabels,
  VIEW_OPTIONS,
  VIEW_PARAM,
  viewRange,
  viewTitle,
  viewTitleShort,
  weekEnds,
  weekOf,
} from "./view";
import { WeekGrid } from "./WeekGrid";

/** Sin la lista todavía: siempre la misma, para no rehacer las cuentas en cada dibujo. */
const NO_REMINDERS: readonly ReminderOut[] = [];

/** La hora de un evento en una línea de «lo que viene»; lo de días enteros no tiene. */
const aheadWhen = (e: DayEvent) => (isSpanning(e) ? "Todo el día" : hhmm(e.start));
/** «Lo de hoy», «Lo del viernes», «Lo del 28 de diciembre» (de + el = del). */
const ofDay = (rel: string) => (rel.startsWith("el ") ? `Lo del ${rel.slice(3)}` : `Lo de ${rel}`);

/**
 * Agenda del diseño nuevo (DESIGN.md §8): el mismo calendario en tres vistas. «Día», la
 * de entrada (demo `views.js → agendaView`): la tira de días (una semana desde hoy, de
 * a siete, sin tope), el hilo del día elegido, su resumen por modo y el alta en lenguaje
 * natural con vista previa antes de crear. «Semana» y «Mes», en grilla, a todo el ancho
 * y sin campo propio (la acción es abrir: un evento, un día o un hueco de la semana; para
 * escribir está el campo global). `/agenda?vista=semana|mes` elige la vista y
 * `?evento=<id>` abre la hoja de ese evento; el día elegido se conserva al cambiar de vista.
 */
export function AgendaScreen() {
  // El día (estable, para las claves de cache) y la hora (se mueve cada medio minuto).
  const localDay = useLocalDay();
  const today = useMemo(() => startOfDay(localDay), [localDay]);
  const now = useNow();
  const activeMode = useActiveMode();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const startChat = useStartChat();
  const chatMode = useNewChatMode();
  // Agendar y recordar son de Productividad: lo que se le pide a Ynara desde acá va
  // en ese modo (o en Automático, que lo elige solo), no en el modo en que se esté.
  const agendaMode = chatMode === AUTO_MODE ? AUTO_MODE : "productividad";
  const calendarInvite = useCalendarInvite();
  const quickRef = useRef<HTMLInputElement>(null);
  const weekRef = useRef<HTMLFieldSetElement>(null);
  const errId = useId();

  // ── La vista: arranca en la de la URL y la sigue si cambia desde afuera (un enlace). ──
  const urlView = parseView(params.get(VIEW_PARAM));
  const [view, setView] = useState<AgendaView>(urlView);
  const [seenUrlView, setSeenUrlView] = useState(urlView);
  if (urlView !== seenUrlView) {
    setSeenUrlView(urlView);
    setView(urlView);
  }
  /** Ya se cambió de vista alguna vez: desde ahí el contenido entra con un fundido. */
  const [switched, setSwitched] = useState(false);

  const [day, setDay] = useState(0);
  const [dir, setDir] = useState(0);
  const [open, setOpen] = useState<DayEvent | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [quick, setQuick] = useState("");
  const [quickError, setQuickError] = useState<string | null>(null);

  const ws = weekOf(day);
  // El rango lo pide la vista (Mes: las semanas de la grilla). `from` es parte de la
  // clave del cache: no cambia mientras el día elegido siga en su semana o su mes.
  const range = viewRange(view, today, day);
  const fromTime = range.from.getTime();
  const from = useMemo(() => new Date(fromTime), [fromTime]);
  const rangeEnd = dayDiff(from, today) + range.days;
  const {
    events: rangeEvents,
    data: rangeData,
    isPending,
    isError,
    isPlaceholderData,
    refetch,
  } = useDayEvents(from, range.days);
  // Un refetch que falla con datos en pantalla no los tapa con el error.
  const failed = isError && !rangeData;
  // El backend corta en `EVENTS_RANGE_LIMIT` y no hay forma de saber si quedó algo
  // afuera: con el tope justo, se avisa.
  const truncated = !isPlaceholderData && (rangeData?.length ?? 0) >= EVENTS_RANGE_LIMIT;
  const { reminders: loadedReminders, data: reminderRows = NO_REMINDERS } = useDayReminders(now);
  const reminderSheet = useReminderSheet(reminderRows, now);
  const allReminders = reminderSheet.visible(loadedReminders);
  const removeNow = useDeleteEventById();

  const removal = useDeferredDelete<{ id: string }>((e) => removeNow.mutateAsync(e.id), {
    done: "Evento borrado.",
    failed: "No pude borrar el evento. Volvió a su lugar.",
  });
  const events = useMemo(
    () => rangeEvents.filter((e) => !removal.hidden.has(e.id)),
    [rangeEvents, removal.hidden],
  );
  // Google se ofrece con nada en lo que se trajo (Día, Semana o Mes) y sin conectar.
  const inviteHere = calendarInvite && events.length === 0;

  const dayAt = (i: number) => addDays(today, i);
  const sel = dayAt(day);
  const list = onDay(events, sel);
  const selTime = sel.getTime();
  const repeats = useMemo(
    () => repeatsOn(reminderRows, new Date(selTime)),
    [reminderRows, selTime],
  );
  const rems = [...onDay(allReminders, sel), ...reminderSheet.visible(repeats)];
  const dayEmpty = !list.length && !rems.length && !isPlaceholderData;

  const show = (i: number) => {
    setDir(Math.sign(i - day));
    setDay(i);
  };
  /** El foco al día marcado de la tira, cuando ya está dibujada (puede no existir aún). */
  const focusSelDay = () =>
    requestAnimationFrame(() =>
      weekRef.current
        ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
        ?.focus({ preventScroll: true }),
    );
  const jump = (i: number) => () => {
    show(i);
    focusSelDay();
  };
  const changeView = (next: AgendaView) => {
    if (next === view) return;
    setView(next);
    setSwitched(true);
    setDir(0);
    // `null` y no el estado actual: así Next toma la dirección nueva (`useSearchParams`).
    window.history.replaceState(
      null,
      "",
      agendaHref(pathname, next, params.get(ITEM_PARAMS.event)),
    );
  };
  /** De una grilla a un día: ese día, en la vista Día, con el foco en la tira. */
  const openDay = (d: Date) => {
    setDay(dayDiff(d, today));
    changeView("dia");
    focusSelDay();
  };

  // ── Enlace profundo: /agenda?evento=<id> abre su hoja, en su día. ──
  const linked = params.get(ITEM_PARAMS.event);
  const linkedQuery = useEventById(linked);
  const [handled, setHandled] = useState<string | null>(null);
  // Sin el parámetro, se olvida: el mismo enlace otra vez vuelve a abrir la hoja.
  if (!linked && handled !== null) setHandled(null);
  useEffect(() => {
    if (!linked || handled === linked) return;
    if (!linkedQuery.isSuccess && !linkedQuery.isError) return;
    setHandled(linked);
    const instance = linkedQuery.data ? occurrenceToShow(linkedQuery.data, new Date()) : null;
    if (!instance) {
      // Ya no está (o no llegó): se dice y se limpia el enlace, como con `?pendiente=`.
      toast("No encontré ese evento.");
      router.replace(agendaHref(pathname, view));
      return;
    }
    setDay(dayDiff(instance.start, today));
    setOpen(instance);
  }, [
    linked,
    handled,
    linkedQuery.isSuccess,
    linkedQuery.isError,
    linkedQuery.data,
    today,
    toast,
    router,
    pathname,
    view,
  ]);
  // Lo demás de ese día, si está en lo que se trajo (un enlace puede abrir otro).
  const openDayEvents = useMemo(
    () =>
      open && rangeData && !isPlaceholderData
        ? eventsNear(events, open, from, addDays(from, range.days))
        : null,
    [open, rangeData, isPlaceholderData, events, from, range.days],
  );
  const closeSheet = () => {
    setOpen(null);
    // Se va solo `?evento=`: la vista queda en la dirección.
    if (linked) router.replace(agendaHref(pathname, view));
  };

  const created = (ev: AgendaEvent) => {
    setDraft(null);
    setQuick("");
    const start = new Date(ev.start_at);
    show(dayDiff(start, today));
    toast(`Agendado ${formatWhen(start, now)}.`, {
      action: { label: "Deshacer", run: () => removeNow.mutate(ev.id) },
    });
  };

  const submitQuick = (e: FormEvent) => {
    e.preventDefault();
    const v = quick.trim();
    if (!v) return;
    const w = parseWhen(v, new Date());
    if (!w.date) {
      setQuickError("No entendí cuándo. Probá «mañana 19 hs» o cargalo a mano.");
      return;
    }
    setQuickError(null);
    setDraft({ title: titleFrom(v, w.used) || "Evento", start: w.date });
  };
  const byHand = () => {
    // Nunca una hora que ya pasó: hoy, la hora que viene; tarde a la noche, mañana a las 9.
    const late = day === 0 && now.getHours() >= 22;
    const at = dayAt(late ? 1 : day);
    if (day === 0 && !late) at.setHours(now.getHours() + 1, 0, 0, 0);
    else at.setHours(9, 0, 0, 0);
    setQuickError(null);
    setDraft({ title: capitalize(quick.trim()), start: at });
  };
  /** Un hueco de la grilla: ese día y esa hora; el qué se escribe en la hoja. */
  const addAt = (at: Date) => setDraft({ title: "", start: at });

  // ── La semana ──
  const week = Array.from({ length: 7 }, (_, k) => {
    const d = dayAt(ws + k);
    return { i: ws + k, d, first: onDay(events, d)[0] };
  });
  const a = dayAt(ws);
  const b = dayAt(ws + 6);
  const weekLabel = `Semana del ${daysRange(a, b)}`;

  // ── Lo que viene: los próximos días con algo (hasta dos semanas desde el elegido) ──
  const aheadOf = (skipContinued: boolean) =>
    daysAhead(events, dayAt(day + 1), rangeEnd - day - 1, 3, skipContinued).map(
      ({ at, list: l }) => ({ i: day + 1 + at, list: l }),
    );
  const ahead = aheadOf(false);
  // En la pila, un evento de varios días es una sola carta (no una por día).
  const stackAhead = aheadOf(true);
  // Uno que se repite va una sola vez: el de hoy si falta, o el próximo.
  const listed = new Set<string>();
  const pendingReminders = allReminders.filter((r) => {
    if (r.done || dayDiff(r.at, now) < 0 || listed.has(r.series)) return false;
    listed.add(r.series);
    return true;
  });
  const remindersNotify = useWillNotify("notify_reminders");

  // Las horas del día salen de lo que tiene hora; lo de días enteros cuenta como evento.
  const hours = timed(list);
  const free = list.length ? longestFree(list, sel, now) : null;
  const counts = modeCounts(list);
  const summaryParts = [
    list.length ? plural(list.length, "evento", "eventos") : null,
    rems.length ? plural(rems.length, "recordatorio", "recordatorios") : null,
  ].filter(Boolean);
  const lastEnd = hours.reduce((m, e) => Math.max(m, e.end.getTime()), 0);

  // ── Semana y Mes: lo que se ve, si hay algo, y lo que dice la línea de estado ──
  const [monday, sunday] = weekEnds(sel);
  const seenFrom = view === "mes" ? from : monday;
  const seenTo = addDays(seenFrom, view === "mes" ? range.days : 7);
  const anySeen = events.some((e) => e.start < seenTo && e.end > seenFrom);
  const period =
    view === "mes"
      ? `en ${monthName(sel)}`
      : showsToday("semana", sel, today)
        ? "esta semana"
        : `del ${daysRange(monday, sunday)}`;
  const steps = stepLabels(view);
  const title = viewTitle(view, sel, today);
  const shownTitle = viewTitleShort(view, sel, today);
  const step = (to: -1 | 1) => () => show(dayDiff(shiftSel(view, sel, to), today));

  const quickAdd = (
    <>
      <form className="y-agenda-add" onSubmit={submitQuick}>
        {/* El «+» abre la hoja de carga a mano (con lo escrito como título), en todos
            los anchos: sin él, la hoja solo se alcanzaba desde el riel o un error. */}
        <button
          type="button"
          className="y-agenda-hand y-press"
          aria-label="Cargar a mano"
          title="Cargar a mano"
          aria-haspopup="dialog"
          onClick={byHand}
        >
          <KitIcon name="nuevo" />
        </button>
        <input
          ref={quickRef}
          type="text"
          value={quick}
          placeholder="Qué y cuándo, como «dentista mañana 19 hs»"
          aria-label="Sumar un evento: qué y cuándo"
          autoComplete="off"
          aria-invalid={quickError ? true : undefined}
          aria-describedby={quickError ? errId : undefined}
          onChange={(e) => {
            setQuick(e.target.value);
            if (quickError) setQuickError(null);
          }}
        />
      </form>
      {quickError ? (
        <p id={errId} className="y-field-error y-agenda-quick-err" role="status">
          {quickError}{" "}
          <button type="button" className="y-link-btn" onClick={byHand}>
            Cargarlo a mano
          </button>
        </p>
      ) : null}
    </>
  );

  return (
    <div className="y-duo y-agenda" data-view={view}>
      <div className="y-duo-full y-agenda-top">
        <div className="y-agenda-head">
          <div className="y-head">
            {view === "dia" ? (
              <p className="y-section-title">
                {capitalize(monthName(sel))} {sel.getFullYear()}
              </p>
            ) : null}
            <h1 className="y-title">
              {shownTitle === title ? (
                title
              ) : (
                <>
                  <span aria-hidden>{shownTitle}</span>
                  <span className="sr-only">{title}</span>
                </>
              )}
            </h1>
          </div>
          <div className="y-agenda-nav">
            {/* Al aparecer no corre nada: en el marco ya ocupaba su lugar; en el celular va
                arriba, en el renglón de la fecha, para no quitarle ancho al título. */}
            <button
              type="button"
              className="y-btn y-btn-ghost y-btn-sm y-agenda-today"
              disabled={showsToday(view, sel, today)}
              onClick={jump(0)}
            >
              Hoy
            </button>
            <button type="button" className="y-icon-btn" aria-label={steps.prev} onClick={step(-1)}>
              <KitIcon name="atras" />
            </button>
            <button
              type="button"
              className="y-icon-btn y-agenda-next-wk"
              aria-label={steps.next}
              onClick={step(1)}
            >
              <KitIcon name="atras" />
            </button>
          </div>
          <Segmented
            label="Vista"
            className="y-agenda-views"
            options={VIEW_OPTIONS}
            value={view}
            onChange={changeView}
          />
        </div>
        {view === "dia" ? (
          <fieldset
            ref={weekRef}
            className={cn(
              "y-agenda-week",
              switched && "y-fade-in",
              isPlaceholderData && "is-loading",
            )}
            aria-label={weekLabel}
            aria-busy={isPlaceholderData || undefined}
            style={{ "--day": day - ws } as CSSProperties}
          >
            <i className="y-agenda-day-ind" aria-hidden />
            {week.map(({ i, d, first }) => (
              <button
                key={i}
                type="button"
                className={cn("y-agenda-day", first && "has-events")}
                aria-pressed={i === day}
                aria-label={`${longDate(d)}${first ? ", con eventos" : ""}`}
                onClick={() => show(i)}
              >
                <span aria-hidden>{weekdayShort(d)}</span>
                <b aria-hidden>{d.getDate()}</b>
                <em
                  aria-hidden
                  style={
                    { "--c": first?.mode ? `var(--m-${first.mode})` : undefined } as CSSProperties
                  }
                />
              </button>
            ))}
          </fieldset>
        ) : null}
      </div>

      {view === "dia" ? (
        <>
          <div className={cn("y-duo-main", switched && "y-fade-in")}>
            <section className="y-agenda-day-block" aria-label={`El día: ${longDate(sel)}`}>
              <Trama className="y-agenda-trama" />
              <div
                key={day}
                className={cn(
                  "y-agenda-day-body",
                  dir > 0 && "y-agenda-from-r",
                  dir < 0 && "y-agenda-from-l",
                  isPlaceholderData && "is-loading",
                )}
                aria-busy={isPlaceholderData || undefined}
              >
                {isPlaceholderData ? (
                  // Cambió la semana y lo de la anterior sigue en pantalla mientras llega
                  // la nueva: lo que se ve del día puede estar incompleto.
                  <p className="y-row-sub y-agenda-loading" role="status">
                    Trayendo la semana…
                  </p>
                ) : null}
                {isPending ? (
                  <p className="y-empty" aria-busy="true">
                    Trayendo tu agenda…
                  </p>
                ) : failed ? (
                  <div className="y-empty" role="alert">
                    <b>No pude traer tu agenda.</b>
                    <button type="button" className="y-link-btn" onClick={() => refetch()}>
                      Reintentar
                    </button>
                  </div>
                ) : (
                  <>
                    {list.length || rems.length || day === 0 ? (
                      <Hilo
                        label={ofDay(relativeDay(sel, now))}
                        events={list}
                        reminders={rems}
                        now={now}
                        here={day === 0 ? null : undefined}
                        weave={dir === 0 && !switched}
                        onOpenEvent={setOpen}
                        onToggleReminder={reminderSheet.toggle}
                        onOpenReminder={reminderSheet.open}
                      />
                    ) : null}
                    {list.length || rems.length || isPlaceholderData ? null : (
                      <div className="y-empty">
                        <b>Nada agendado {relativeDay(sel, now)}.</b>
                        {/* Una agenda entera vacía y Google sin conectar: también se
                            ofrece traer los eventos de ahí. */}
                        {inviteHere ? (
                          <span>
                            Escribilo acá abajo o{" "}
                            <CalendarInvite
                              suffix="."
                              onConnected={() => quickRef.current?.focus()}
                            />
                          </span>
                        ) : (
                          <span>Escribilo acá abajo y lo sumo.</span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
              {quickAdd}
            </section>
          </div>

          <div className={cn("y-duo-side", switched && "y-fade-in")}>
            {/* El día vacío ya lo dice el vacío de la izquierda: sin «Un día libre». */}
            {dayEmpty ? null : (
              <section
                className={cn("y-section", isPlaceholderData && "is-loading")}
                aria-labelledby={`${errId}-sum`}
                aria-busy={isPlaceholderData || undefined}
              >
                <h2 id={`${errId}-sum`} className="y-section-title">
                  {day === 0 ? "Tu día" : capitalize(relativeDay(sel, now))}
                </h2>
                <p className="y-agenda-sum-big">
                  {summaryParts.length ? summaryParts.join(" y ") : "Un día libre"}
                </p>
                {hours[0] ? (
                  <p className="y-row-sub y-tnum">
                    De {hhmm(hours[0].start)} a {hhmm(new Date(lastEnd))}
                  </p>
                ) : null}
                {free ? (
                  <p className="y-agenda-sum-free">
                    <span className="y-row-sub">Rato libre más largo</span>
                    <b className="y-tnum">
                      De {shortHour(free[0])} a {shortHour(free[1])}
                    </b>
                  </p>
                ) : null}
                {counts.length ? (
                  <div className="y-agenda-sum-modes">
                    <div className="y-agenda-sum-bar" aria-hidden>
                      {counts.map(([m, n]) => (
                        <i
                          key={m ?? "sin"}
                          style={
                            { flex: n, "--c": m ? `var(--m-${m})` : undefined } as CSSProperties
                          }
                        />
                      ))}
                    </div>
                    <p className="y-row-sub">
                      {counts
                        .map(([m, n]) => `${m ? MODE_BY_ID[m].label : "Sin modo"} ${n}`)
                        .join(" · ")}
                    </p>
                  </div>
                ) : null}
              </section>
            )}
            {ahead.length ? (
              <section className="y-section y-agenda-ahead" aria-labelledby={`${errId}-ahead`}>
                <h2 id={`${errId}-ahead`} className="y-section-title">
                  Lo que viene
                </h2>
                <div className="y-rows">
                  {ahead.map(({ i, list: l }) => (
                    <button
                      key={i}
                      type="button"
                      className="y-row y-agenda-ahead-row"
                      onClick={jump(i)}
                    >
                      <span className="y-row-sub">{capitalize(relativeDay(dayAt(i), now))}</span>
                      <span className="y-row-title">{l[0]?.title}</span>
                      <span className="y-row-sub y-tnum">
                        {l.length > 1 ? `y ${l.length - 1} más` : l[0] ? aheadWhen(l[0]) : ""}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </>
      ) : (
        // Semana y Mes ocupan las dos columnas: una línea de estado que no corre la
        // grilla (en el marco, en el aire de arriba; en el celular, debajo) y la grilla,
        // que llega hasta el velo del campo global.
        <div key={view} className="y-duo-full y-agenda-view y-fade-in">
          <div className="y-agenda-view-note">
            {failed ? null : isPending || isPlaceholderData ? (
              <p className="y-row-sub" role="status">
                {isPending
                  ? "Trayendo tu agenda…"
                  : view === "mes"
                    ? "Trayendo el mes…"
                    : "Trayendo la semana…"}
              </p>
            ) : truncated ? (
              <p className="y-row-sub">
                Son muchos eventos para traerlos de una vez: puede que falten los últimos.
              </p>
            ) : anySeen ? null : (
              <p className="y-row-sub">
                <b>Nada agendado {period}.</b>{" "}
                {/* En el celular la semana es una lista: no hay huecos que tocar. */}
                {/* Con nada a la vista y Google sin conectar, la misma frase ofrece traerlo. */}
                {view === "semana" ? (
                  <span className="y-agenda-frame-only">
                    {inviteHere
                      ? "Tocá un hueco, pedímelo o "
                      : "Tocá un hueco o pedímelo y lo sumo."}
                  </span>
                ) : null}
                <span className={cn(view === "semana" && "y-agenda-phone-only")}>
                  {inviteHere ? "Pedímelo o " : "Pedímelo y lo sumo."}
                </span>
                {inviteHere ? <CalendarInvite suffix="." /> : null}
              </p>
            )}
          </div>
          {failed ? (
            <div className="y-empty" role="alert">
              <b>No pude traer tu agenda.</b>
              <button type="button" className="y-link-btn" onClick={() => refetch()}>
                Reintentar
              </button>
            </div>
          ) : (
            <div className={cn("y-agenda-view-grid", isPlaceholderData && "is-loading")}>
              {view === "semana" ? (
                <WeekGrid
                  sel={sel}
                  today={today}
                  now={now}
                  events={events}
                  loading={isPending}
                  onOpenEvent={setOpen}
                  onOpenDay={openDay}
                  onAdd={addAt}
                />
              ) : (
                <MonthGrid
                  sel={sel}
                  today={today}
                  now={now}
                  events={events}
                  loading={isPending}
                  onOpenEvent={setOpen}
                  onOpenDay={openDay}
                  onMove={(d) => show(dayDiff(d, today))}
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* En el riel, en las tres vistas: el alta a mano (la hoja, con la hora que viene). */}
      <RailActions
        actions={[
          { id: "evento", label: "Nuevo evento", icon: "nuevo", dialog: true, onClick: byHand },
        ]}
      />
      {/* En grilla el panel queda entero (sin rincón): la semana y el mes llegan hasta el
          domingo sin nada encima. Sus atajos están en la cabecera y en el campo global. */}
      <FrameSlot name="corner">
        {view === "dia" ? (
          <CornerChips
            title="Agenda rápida"
            chips={[
              { id: "hoy", label: "Hoy", onClick: jump(0) },
              { id: "manana", label: "Mañana", onClick: jump(1) },
              { id: "semana", label: "Semana que viene", onClick: jump(weekOf(day) + 7) },
              {
                id: "que-tengo",
                label: "¿Qué tengo esta semana?",
                onClick: () => startChat(agendaMode, "¿Qué tengo esta semana?", { send: true }),
              },
              {
                id: "foco",
                label: "Un rato de foco",
                onClick: () => startChat(agendaMode, "Bloqueame una hora de foco mañana a las 9"),
              },
            ]}
          />
        ) : null}
      </FrameSlot>
      <FrameSlot name="stack">
        {stackAhead.length ? (
          <StackCards
            memoryKey="agenda-dias"
            label="Los próximos días"
            cards={stackAhead.map(({ i, list: l }) => ({
              id: `d${i}`,
              meta:
                i - day === 1 && day === 0
                  ? "Mañana"
                  : `${capitalize(weekdayName(dayAt(i)))} ${dayAt(i).getDate()}`,
              title: l[0]?.title ?? "",
              sub: l[0]
                ? `${aheadWhen(l[0])}${l.length > 1 ? ` · y ${l.length - 1} más` : l[0].location ? ` · ${l[0].location}` : ""}`
                : undefined,
              onClick: jump(i),
            }))}
          />
        ) : null}
      </FrameSlot>
      <FrameSlot name="fan">
        <FanCards
          title="Recordatorios"
          action={{
            label: "Pedirle un recordatorio a Ynara",
            icon: "nuevo",
            onClick: () => startChat(agendaMode, "Recordame "),
          }}
          cards={
            pendingReminders.length
              ? pendingReminders.slice(0, 4).map((r) => ({
                  id: r.id,
                  title: r.text,
                  sub: capitalize(formatWhen(r.at, now)),
                  onClick: jump(dayDiff(r.at, today)),
                }))
              : [
                  {
                    id: "nada",
                    title: "Nada para recordar",
                    // «Te aviso» solo si el aviso de verdad llega a este dispositivo.
                    sub: remindersNotify ? "Pedímelo y te aviso." : "Pedímelo y lo anoto.",
                  },
                ]
          }
        />
      </FrameSlot>

      <EventSheet
        event={open}
        now={now}
        day={openDayEvents}
        onClose={closeSheet}
        onDelete={(e) => {
          closeSheet();
          removal.start({ id: e.id });
        }}
      />
      <ReminderSheet {...reminderSheet.sheet} />
      <NewEventSheet
        draft={draft}
        now={now}
        defaultMode={activeMode}
        onClose={() => setDraft(null)}
        onCreated={created}
      />
    </div>
  );
}
