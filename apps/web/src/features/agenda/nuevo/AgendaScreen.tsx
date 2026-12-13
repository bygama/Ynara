"use client";

import { type AgendaEvent, useDeleteEventById } from "@ynara/core/features/agenda";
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
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { KitIcon } from "@/components/kit/KitIcon";
import { StackCards } from "@/components/kit/StackCards";
import { Trama } from "@/components/kit/Textures";
import { useToast } from "@/components/kit/ToastStack";
import { MODE_BY_ID } from "@/components/ui/modes";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useStartChat } from "@/features/chat/useStartChat";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useLocalDay } from "@/hooks/useLocalDay";
import { cn } from "@/lib/cn";
import "../agenda.css";
import { useDayEvents, useDayReminders, useEventById, useSetReminderDone } from "./data";
import {
  type DayEvent,
  type DayReminder,
  longestFree,
  modeCounts,
  occurrenceToShow,
  onDay,
  plural,
} from "./day";
import { EventSheet } from "./EventSheet";
import { Hilo } from "./Hilo";
import { type EventDraft, NewEventSheet } from "./NewEventSheet";
import { parseWhen, titleFrom } from "./parseWhen";
import {
  addDays,
  capitalize,
  dayDiff,
  formatWhen,
  hhmm,
  longDate,
  monthName,
  relativeDay,
  shortHour,
  startOfDay,
  weekdayName,
} from "./time";
import { useDeferredDelete } from "./useDeferredDelete";
import { useNow } from "./useNow";

/** Cuántos días trae la Agenda de una vez: la semana a la vista y dos más (lo que viene). */
const RANGE_DAYS = 21;
const weekOf = (i: number) => Math.floor(i / 7) * 7;
/** «Lo de hoy», «Lo del viernes», «Lo del 28 de diciembre» (de + el = del). */
const ofDay = (rel: string) => (rel.startsWith("el ") ? `Lo del ${rel.slice(3)}` : `Lo de ${rel}`);

/**
 * Agenda del diseño nuevo (DESIGN.md §8, demo `views.js → agendaView`): la tira de
 * días (una semana desde hoy, de a siete, sin tope), el hilo del día elegido, su
 * resumen por modo y el alta en lenguaje natural con vista previa antes de crear.
 * Sin Lista, Semana ni Mes. `/agenda?evento=<id>` abre la hoja de ese evento.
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
  const quickRef = useRef<HTMLInputElement>(null);
  const weekRef = useRef<HTMLFieldSetElement>(null);
  const errId = useId();

  const [day, setDay] = useState(0);
  const [dir, setDir] = useState(0);
  const [open, setOpen] = useState<DayEvent | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [quick, setQuick] = useState("");
  const [quickError, setQuickError] = useState<string | null>(null);

  const ws = weekOf(day);
  const from = useMemo(() => addDays(today, ws), [today, ws]);
  const {
    events: rangeEvents,
    data: rangeData,
    isPending,
    isError,
    isPlaceholderData,
    refetch,
  } = useDayEvents(from, RANGE_DAYS);
  // Un refetch que falla con datos en pantalla no los tapa con el error.
  const failed = isError && !rangeData;
  const { reminders: allReminders } = useDayReminders();
  const setDone = useSetReminderDone();
  const removeNow = useDeleteEventById();

  const removal = useDeferredDelete<{ id: string }>((e) => removeNow.mutateAsync(e.id), {
    done: "Evento borrado.",
    failed: "No pude borrar el evento. Volvió a su lugar.",
  });
  const events = useMemo(
    () => rangeEvents.filter((e) => !removal.hidden.has(e.id)),
    [rangeEvents, removal.hidden],
  );

  const dayAt = (i: number) => addDays(today, i);
  const sel = dayAt(day);
  const list = onDay(events, sel);
  const rems = onDay(allReminders, sel);

  const show = (i: number) => {
    setDir(Math.sign(i - day));
    setDay(i);
  };
  const jump = (i: number) => () => {
    show(i);
    requestAnimationFrame(() =>
      weekRef.current
        ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
        ?.focus({ preventScroll: true }),
    );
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
      router.replace(pathname);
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
  ]);
  const closeSheet = () => {
    setOpen(null);
    if (linked) router.replace(pathname);
  };

  const toggleReminder = (r: DayReminder) => {
    const done = !r.done;
    setDone.mutate({ id: r.id, done });
    if (done) {
      toast("Listo, recordatorio hecho.", {
        action: { label: "Deshacer", run: () => setDone.mutate({ id: r.id, done: false }) },
      });
    }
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

  // ── La semana ──
  const week = Array.from({ length: 7 }, (_, k) => {
    const d = dayAt(ws + k);
    return { i: ws + k, d, first: onDay(events, d)[0] };
  });
  const a = dayAt(ws);
  const b = dayAt(ws + 6);
  const weekLabel = `Semana del ${a.getDate()}${
    a.getMonth() !== b.getMonth() ? ` de ${monthName(a)}` : ""
  } al ${b.getDate()} de ${monthName(b)}`;

  // ── Lo que viene: los próximos días con algo (hasta dos semanas desde el elegido) ──
  const ahead: { i: number; list: DayEvent[] }[] = [];
  for (let i = day + 1; i < ws + RANGE_DAYS && ahead.length < 3; i++) {
    const l = onDay(events, dayAt(i));
    if (l.length) ahead.push({ i, list: l });
  }
  const pendingReminders = allReminders.filter((r) => !r.done && dayDiff(r.at, now) >= 0);

  const free = list.length ? longestFree(list, sel, now) : null;
  const counts = modeCounts(list);
  const summaryParts = [
    list.length ? plural(list.length, "evento", "eventos") : null,
    rems.length ? plural(rems.length, "recordatorio", "recordatorios") : null,
  ].filter(Boolean);
  const lastEnd = list.reduce((m, e) => Math.max(m, e.end.getTime()), 0);

  return (
    <div className="y-duo y-agenda">
      <div className="y-duo-full y-agenda-top">
        <div className="y-agenda-head">
          <div className="y-head">
            <p className="y-section-title">
              {capitalize(monthName(sel))} {sel.getFullYear()}
            </p>
            <h1 className="y-title">
              {capitalize(weekdayName(sel))} {sel.getDate()}
            </h1>
          </div>
          <div className="y-agenda-nav">
            {day !== 0 ? (
              <button type="button" className="y-btn y-btn-ghost y-btn-sm" onClick={jump(0)}>
                Hoy
              </button>
            ) : null}
            <button
              type="button"
              className="y-icon-btn"
              aria-label="Semana anterior"
              onClick={() => show(day - 7)}
            >
              <KitIcon name="atras" />
            </button>
            <button
              type="button"
              className="y-icon-btn y-agenda-next-wk"
              aria-label="Semana siguiente"
              onClick={() => show(day + 7)}
            >
              <KitIcon name="atras" />
            </button>
          </div>
        </div>
        <fieldset
          ref={weekRef}
          className={cn("y-agenda-week", isPlaceholderData && "is-loading")}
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
              <span aria-hidden>{capitalize(weekdayName(d).slice(0, 3))}</span>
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
      </div>

      <div className="y-duo-main">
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
                    weave={dir === 0}
                    onOpenEvent={setOpen}
                    onToggleReminder={toggleReminder}
                  />
                ) : null}
                {list.length || rems.length || isPlaceholderData ? null : (
                  <p className="y-empty">
                    <b>Nada agendado {relativeDay(sel, now)}.</b>
                    Escribilo acá abajo y lo sumo.
                  </p>
                )}
              </>
            )}
          </div>
          <form className="y-agenda-add" onSubmit={submitQuick}>
            <KitIcon name="nuevo" />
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
        </section>
      </div>

      <div className="y-duo-side">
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
          {list.length && list[0] ? (
            <p className="y-row-sub y-tnum">
              De {hhmm(list[0].start)} a {hhmm(new Date(lastEnd))}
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
                    style={{ flex: n, "--c": m ? `var(--m-${m})` : undefined } as CSSProperties}
                  />
                ))}
              </div>
              <p className="y-row-sub">
                {counts.map(([m, n]) => `${m ? MODE_BY_ID[m].label : "Sin modo"} ${n}`).join(" · ")}
              </p>
            </div>
          ) : null}
        </section>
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
                    {l.length > 1 ? `y ${l.length - 1} más` : l[0] ? hhmm(l[0].start) : ""}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>

      <FrameSlot name="corner">
        <CornerChips
          title="Agenda rápida"
          chips={[
            {
              id: "sumar",
              label: "Sumar evento",
              primary: true,
              onClick: () => quickRef.current?.focus(),
            },
            { id: "hoy", label: "Hoy", onClick: jump(0) },
            { id: "manana", label: "Mañana", onClick: jump(1) },
            { id: "semana", label: "Semana que viene", onClick: jump(weekOf(day) + 7) },
            {
              id: "que-tengo",
              label: "¿Qué tengo esta semana?",
              onClick: () => startChat(chatMode, "¿Qué tengo esta semana?", { send: true }),
            },
            {
              id: "foco",
              label: "Un rato de foco",
              onClick: () => startChat(chatMode, "Bloqueame una hora de foco mañana a las 9"),
            },
          ]}
        />
      </FrameSlot>
      <FrameSlot name="stack">
        {ahead.length ? (
          <StackCards
            memoryKey="agenda-dias"
            label="Los próximos días"
            cards={ahead.map(({ i, list: l }) => ({
              id: `d${i}`,
              meta:
                i - day === 1 && day === 0
                  ? "Mañana"
                  : `${capitalize(weekdayName(dayAt(i)))} ${dayAt(i).getDate()}`,
              title: l[0]?.title ?? "",
              sub: l[0]
                ? `${hhmm(l[0].start)}${l.length > 1 ? ` · y ${l.length - 1} más` : l[0].location ? ` · ${l[0].location}` : ""}`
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
            onClick: () => startChat(chatMode, "Recordame "),
          }}
          cards={
            pendingReminders.length
              ? pendingReminders.slice(0, 4).map((r) => ({
                  id: r.id,
                  title: r.text,
                  sub: capitalize(formatWhen(r.at, now)),
                  onClick: jump(dayDiff(r.at, today)),
                }))
              : [{ id: "nada", title: "Nada para recordar", sub: "Pedímelo y te aviso." }]
          }
        />
      </FrameSlot>

      <EventSheet
        event={open}
        now={now}
        onClose={closeSheet}
        onDelete={(e) => {
          closeSheet();
          removal.start({ id: e.id });
        }}
      />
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
