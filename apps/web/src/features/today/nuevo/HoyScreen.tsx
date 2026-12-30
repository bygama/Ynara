"use client";

import { useCreateEvent, useDeleteEventById } from "@ynara/core/features/agenda";
import {
  isTaskGone,
  NoAnswerError,
  type Suggestion,
  type Task,
  useCreateTask,
  useDeleteTask,
  useRecap,
  useSuggestions,
  useTasks,
  useToggleTask,
} from "@ynara/core/features/today";
import type { ChatRequestMode, Mode } from "@ynara/shared-schemas";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { ITEM_PARAMS } from "@/components/frame/links";
import { RailActions } from "@/components/frame/RailActions";
import { reminderMode } from "@/components/frame/reminderMode";
import { Button } from "@/components/kit/Button";
import { CornerChips } from "@/components/kit/CornerChips";
import { DragSheet } from "@/components/kit/DragSheet";
import { FanCards } from "@/components/kit/FanCards";
import { KitIcon } from "@/components/kit/KitIcon";
import { glint } from "@/components/kit/micro";
import { Row, RowList } from "@/components/kit/Row";
import { StackCards } from "@/components/kit/StackCards";
import { EmptyState, LoadError, Skeleton } from "@/components/kit/States";
import { Disclosure } from "@/components/kit/Tabs";
import { Waves } from "@/components/kit/Textures";
import { useToast } from "@/components/kit/ToastStack";
import { useDayEvents, useDayReminders } from "@/features/agenda/nuevo/data";
import { type DayEvent, firstGap, onDay, upcoming } from "@/features/agenda/nuevo/day";
import {
  EventItem,
  eventActions,
  eventCard,
  type OpenEvent,
} from "@/features/agenda/nuevo/EventItem";
import { EventSheet, type EventSheetView } from "@/features/agenda/nuevo/EventSheet";
import { eventsNear } from "@/features/agenda/nuevo/eventView";
import { Hilo } from "@/features/agenda/nuevo/Hilo";
import { parseWhen, titleFrom } from "@/features/agenda/nuevo/parseWhen";
import {
  ReminderSheet,
  readReminder,
  useReminderSheet,
} from "@/features/agenda/nuevo/ReminderSheet";
import { refocus } from "@/features/agenda/nuevo/refocus";
import {
  addDays,
  capitalize,
  dayDiff,
  formatWhen,
  hhmm,
  isoLocal,
  longDate,
  relativeDay,
  shortHour,
  startOfDay,
} from "@/features/agenda/nuevo/time";
import { useDeferredDelete } from "@/features/agenda/nuevo/useDeferredDelete";
import { useNow } from "@/features/agenda/nuevo/useNow";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useStartChat } from "@/features/chat/useStartChat";
import { GuideSheet } from "@/features/guide/GuideSheet";
import { InstallOffer } from "@/features/install/components/InstallOffer";
import { ABOUT_PATH, useAboutPending } from "@/features/onboarding/aboutLater";
import { useMe } from "@/features/profile/api";
import { PushNudge, useNudgeClock, usePushNudge } from "@/features/push/PushNudge";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useUserStore } from "@/stores/user";
// Hoy comparte con Agenda el hilo, los datos del día y sus hojas: vienen de
// `agenda/nuevo` y sus estilos de `agenda.css` (clases `y-agenda-*`), a propósito.
import "@/features/agenda/agenda.css";
import "../today.css";
import { greet } from "../format";
import { useToday } from "../useToday";
import { type FirstStep, inFirstDays, isAdvice, nowPhrase, pickNow } from "./ahora";
import { DayRecapSheet } from "./DayRecapSheet";
import { CalendarStepNow, chatStep, STEP_COPY, StepNow, useFirstSteps } from "./firstSteps";
import { TaskList } from "./TaskList";
import { TaskSheet } from "./TaskSheet";
import { scheduledAt, splitTasks } from "./tasks";

/** Cuántos pendientes muestra Hoy antes de «Y N más» (DESIGN.md §8: como mucho cinco). */
const VISIBLE_TASKS = 5;
/** Cuántos de «Para después» se ven en el panel, y cuántas cartas entran en el abanico. */
const VISIBLE_LATER = 3;
const FAN_CARDS = 4;
/**
 * Cuántos días por delante mira Hoy para «Lo próximo» y la pila. Con dos semanas, un
 * corte de fiestas o unas vacaciones dejaban Hoy sin próximo (y pidiendo agendar) aunque
 * la agenda tuviera cosas a los 15 días. Seis semanas cubren un corte largo; el backend
 * ordena por inicio, así que el tope de filas nunca se come el más cercano.
 */
const AHEAD_DAYS = 42;
/** Cuánto dura un rato bloqueado al aceptar una sugerencia. */
const SUGGESTION_MIN = 60;
/** Desde qué hora el resumen del día pasa adelante en la pila. */
const RECAP_HOUR = 20;

/**
 * El consejo del día por modo, como acción: abre el chat en ese modo con lo que la
 * persona le pediría a Ynara ya escrito (el título del consejo le habla a ella). No se
 * manda solo: lo que sale en la charla lo dice ella. Bienestar abre la charla vacía
 * (un «necesito un rato» no se escribe por nadie) y Memoria lleva a la red.
 */
const ADVICE: Record<Mode, { label: string; prompt?: string; href?: string }> = {
  productividad: { label: "Armar la lista", prompt: "Ayudame a armar la lista de hoy." },
  estudio: { label: "Repasar", prompt: "Quiero repasar lo que estoy estudiando." },
  bienestar: { label: "Charlarlo" },
  vida: { label: "Pedir una recomendación", prompt: "Recomendame algo." },
  memoria: { label: "Ver tu memoria", href: "/memoria" },
};

/**
 * Las ideas fijas del abanico cuando no hay nada más que poner: siempre algo para
 * hacer con Ynara (la columna nunca queda vacía). Abren el chat con el pedido escrito,
 * sin mandarlo. Ninguna repite un atajo del rincón («Recordame algo», «Hablar»).
 */
const IDEAS: readonly {
  id: string;
  title: string;
  sub: string;
  mode: ChatRequestMode;
  prompt?: string;
}[] = [
  {
    id: "idea-lista",
    title: "Armar la lista de hoy",
    sub: "Te ayudo a ordenar lo que tenés.",
    mode: "productividad",
    prompt: "Ayudame a armar la lista de hoy.",
  },
  {
    id: "idea-semana",
    title: "Planear la semana",
    sub: "Vemos qué viene y qué falta.",
    mode: "productividad",
    prompt: "Ayudame a planear la semana.",
  },
  {
    id: "idea-charla",
    title: "Charlar un rato",
    sub: "Contame cómo venís, sin apuro.",
    mode: "bienestar",
  },
];
/** Cuántas cartas lleva el abanico de ideas. */
const IDEA_CARDS = 3;

/** Cómo empiezan las sugerencias para preparar un pendiente (`services/today.py`). */
const PREP_PREFIX = "Preparate para ";

/** Cuánto antes de un evento el «Ahora» deja de proponer pasos y dice lo del momento. */
const BUSY_AHEAD_MS = 60 * 60_000;

/**
 * Hoy del diseño nuevo (DESIGN.md §8, demo `views.js → hoyView`): el saludo, «Lo
 * próximo» con su cuenta regresiva, el hilo del día con eventos y recordatorios y el
 * «Ahora» de Ynara (una sugerencia con su porqué, o lo que pasa en este momento), y
 * los pendientes con alta, hoja, modo y lo importante. «Para después», los vencidos,
 * el rato libre y «Lo próximo» se calculan en el cliente. `/hoy?pendiente=<id>` abre
 * la hoja de ese pendiente.
 */
export function HoyScreen() {
  return (
    <>
      <HoyContent />
      {/* El territorio, al pie: ocupa el aire que deja libre el día. */}
      <Waves floor />
    </>
  );
}

function HoyContent() {
  const localDay = useToday();
  const today = useMemo(() => startOfDay(localDay), [localDay]);
  const now = useNow();
  const reduced = useReducedMotion();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const startChat = useStartChat();
  const chatMode = useNewChatMode();
  const { openVoice } = useFrameActions();
  const name = useUserStore((s) => s.displayName);
  const token = useUserStore((s) => s.token);
  const me = useMe({ enabled: Boolean(token) });
  const aboutPending = useAboutPending();

  const tasksQuery = useTasks();
  const suggestions = useSuggestions();
  const recap = useRecap();
  const agenda = useDayEvents(today, AHEAD_DAYS);
  const rangeEvents = agenda.events;
  const remindersQuery = useDayReminders(now);
  const remindersFailed = remindersQuery.isError && !remindersQuery.data;
  // Hasta tener la agenda y los recordatorios, el «Ahora» no afirma nada ni propone un hueco.
  const agendaReady = agenda.isSuccess && !remindersQuery.isPending;
  const reminderSheet = useReminderSheet(remindersQuery.data ?? [], now);
  const reminders = reminderSheet.visible(remindersQuery.reminders);
  const toggle = useToggleTask();
  const createTask = useCreateTask();
  const createEvent = useCreateEvent();
  const removeEventNow = useDeleteEventById();
  const deleteTask = useDeleteTask();

  const [openTask, setOpenTask] = useState<Task | null>(null);
  const [openEvent, setOpenEvent] = useState<DayEvent | null>(null);
  const [eventView, setEventView] = useState<EventSheetView>("read");
  const [laterOpen, setLaterOpen] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  /** Lo que hay en el campo ahora mismo; `null` si la pantalla ya no está. */
  const field = useRef<string | null>("");
  useEffect(() => {
    field.current ??= "";
    return () => {
      field.current = null;
    };
  }, []);
  const write = (text: string) => {
    if (field.current !== null) field.current = text;
    setDraft(text);
  };
  const [closedHere, setClosedHere] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  const taskRemoval = useDeferredDelete<Task>((t) => deleteTask.mutateAsync(t), {
    done: "Pendiente borrado.",
    failed: "No pude borrar el pendiente. Volvió a la lista.",
  });
  const eventRemoval = useDeferredDelete<{ id: string }>((e) => removeEventNow.mutateAsync(e.id), {
    done: "Evento borrado.",
    failed: "No pude borrar el evento. Volvió a su lugar.",
  });

  const events = rangeEvents.filter((e) => !eventRemoval.hidden.has(e.id));
  const showEvent: OpenEvent = (event, view = "read") => {
    setEventView(view);
    setOpenEvent(event);
  };
  const removeEvent = (e: DayEvent) => {
    eventRemoval.start({ id: e.id });
    refocus();
  };
  const actionsFor = (event: DayEvent) => eventActions(event, now, showEvent, removeEvent);
  const todays = onDay(events, now);
  const todaysReminders = onDay(reminders, now);
  const next = upcoming(events, now, AHEAD_DAYS);
  // Los recordatorios de otros días (los de hoy ya están en el hilo), uno por serie.
  const seenSeries = new Set<string>();
  const remindersAfter = reminders.filter((r) => {
    if (r.done || dayDiff(r.at, now) < 1 || seenSeries.has(r.series)) return false;
    seenSeries.add(r.series);
    return true;
  });
  const tasksData = tasksQuery.data;
  // La lista animada necesita que las filas sean las mismas mientras no cambien los datos.
  const {
    today: list,
    later,
    done,
  } = useMemo(
    () =>
      splitTasks(
        (tasksData ?? []).filter((t) => !taskRemoval.hidden.has(t.id)),
        now,
        closedHere,
      ),
    [tasksData, taskRemoval.hidden, now, closedHere],
  );
  const allDone = list.length > 0 && list.every((h) => h.task.status === "done");
  // Para el empujón de los avisos: algo por delante que valga la pena avisar.
  const hasUpcoming =
    next.length > 0 || reminders.some((r) => !r.done && r.at.getTime() > now.getTime());
  // Cuando el empujón se va, el foco pasa al título del «Ahora» que entra (no se pierde
  // en el documento).
  const nowTitle = useRef<HTMLParagraphElement>(null);
  const focusNow = useRef(false);
  const moveFocus = () => {
    focusNow.current = true;
  };
  // Los primeros pasos: solo en las primeras dos semanas de la cuenta (`ahora.ts`).
  const firstDays = inFirstDays(me.isError ? null : me.data?.created_at, now) === true;
  const nudge = usePushNudge(hasUpcoming, moveFocus, { firstUse: firstDays });
  // Google no cargó en esta visita: el paso del calendario se saltea (no tendría botón).
  const [calendarDown, setCalendarDown] = useState(false);
  const onCalendarDown = useCallback(() => setCalendarDown(true), []);
  const steps = useFirstSteps({
    day: `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`,
    active: firstDays,
    userId: me.data?.id,
    upcoming: hasUpcoming,
    calendarDown,
    planned:
      rangeEvents.length > 0 || reminders.length > 0
        ? "done"
        : agenda.isError || remindersQuery.isError
          ? "na"
          : !agendaReady || remindersQuery.isPending
            ? null
            : "pending",
    push: nudge.status,
  });
  useEffect(() => {
    if (focusNow.current && nowTitle.current) {
      focusNow.current = false;
      nowTitle.current.focus();
    }
  });

  // ── Enlaces: /hoy?pendiente=<id> abre su hoja; ?welcome=true saluda una vez. ──
  const linked = params.get(ITEM_PARAMS.task);
  const welcome = params.get("welcome") === "true";
  const [handled, setHandled] = useState<string | null>(null);
  // Sin el parámetro, se olvida: el mismo enlace otra vez vuelve a abrir la hoja.
  if (!linked && handled !== null) setHandled(null);
  useEffect(() => {
    if (!linked || handled === linked || !tasksQuery.data) return;
    setHandled(linked);
    const found = tasksQuery.data.find((t) => t.id === linked);
    if (found) setOpenTask(found);
    else {
      toast("No encontré ese pendiente.");
      router.replace(pathname);
    }
  }, [linked, handled, tasksQuery.data, router, pathname, toast]);
  useEffect(() => {
    if (!welcome) return;
    toast("Listo, ya podés arrancar.");
    router.replace(pathname);
  }, [welcome, toast, router, pathname]);
  const closeTask = () => {
    setOpenTask(null);
    if (linked) router.replace(pathname);
  };

  // ── El «Ahora»: una propuesta por vez (`ahora.ts`), o lo que pasa en este momento. ──
  const timedToday = todays.filter((e) => !e.allDay);
  const remindersAhead = todaysReminders.filter((r) => !r.done && r.at > now);
  const pick = pickNow({
    agendaError: agenda.isError,
    agendaReady,
    // Sin saber todavía si la cuenta es nueva, el «Ahora» espera (no cambia enseguida).
    firstStep:
      token && me.isPending
        ? { step: null, deciding: true }
        : { step: steps.step, deciding: steps.deciding },
    push: { show: nudge.show, deciding: nudge.deciding },
    suggestions: suggestions.data ?? [],
    dismissed,
    dayFree: !timedToday.some((e) => e.end > now) && remindersAhead.length === 0,
    busyNow: timedToday.some(
      (e) => e.end > now && e.start.getTime() - now.getTime() <= BUSY_AHEAD_MS,
    ),
    // Después de un «Ahora no» a un paso, el «Ahora» no propone nada más hasta mañana.
    quiet: steps.quiet,
  });
  useNudgeClock(pick.kind === "push" || (pick.kind === "step" && pick.step === "avisos"));
  const suggestion: Suggestion | undefined =
    pick.kind === "suggestion" ? pick.suggestion : undefined;
  const openDay = useMemo(
    () =>
      openEvent && agendaReady
        ? eventsNear(events, openEvent, today, addDays(today, AHEAD_DAYS))
        : null,
    [openEvent, agendaReady, events, today],
  );
  const gap = suggestion && agendaReady ? firstGap(todays, now, SUGGESTION_MIN) : null;
  const dismiss = (s: Suggestion) => {
    moveFocus();
    setDismissed((prev) => new Set(prev).add(s.id));
  };
  const restore = (s: Suggestion) =>
    setDismissed((prev) => {
      const next = new Set(prev);
      next.delete(s.id);
      return next;
    });
  const dismissStep = (step: FirstStep) => {
    moveFocus();
    steps.dismiss(step);
  };
  const runAdvice = (mode: Mode) => {
    const a = ADVICE[mode];
    if (a.href) router.push(a.href);
    else startChat(mode as ChatRequestMode, a.prompt);
  };
  // La frase del «Ahora» sin nada para proponer: siempre verdad sobre el hilo.
  const nothingToday = todays.length === 0 && todaysReminders.length === 0;
  const line =
    nothingToday && remindersFailed
      ? "Hoy no tenés eventos."
      : nowPhrase(todays, todaysReminders, now);
  // El día vacío invita con una acción; recién dicho «Ahora no», solo la frase.
  const emptyInvite = pick.kind === "line" && nothingToday && !steps.quiet;
  const prepPrompt = (s: Suggestion) => {
    if (!s.title.startsWith(PREP_PREFIX)) return s.title;
    const task = s.title.slice(PREP_PREFIX.length);
    // En la voz de la persona: «Revisar briefs» va en minúscula, una sigla («ONU») no.
    const lower = /^\p{Lu}\p{Ll}/u.test(task) ? task[0]?.toLowerCase() + task.slice(1) : task;
    return `Ayudame a prepararme para ${lower}.`;
  };
  // La sugerencia se va recién cuando el evento existe; si falla, queda; si se
  // deshace, vuelve.
  // Un toque por vez: mientras se crea, otro toque no crea un segundo evento. La ref
  // corta aunque los dos toques lleguen antes de pintar.
  const blocking = useRef(false);
  const addRef = useRef<HTMLInputElement>(null);
  const accept = async (s: Suggestion, at: Date) => {
    if (blocking.current) return;
    blocking.current = true;
    try {
      const ev = await createEvent.mutateAsync({
        title: s.title,
        start_at: isoLocal(at),
        duration_min: SUGGESTION_MIN,
        mode: s.mode,
      });
      dismiss(s);
      toast(`Bloqueado ${formatWhen(at, now)}.`, {
        action: {
          label: "Deshacer",
          run: () =>
            removeEventNow.mutateAsync(ev.id).then(
              () => restore(s),
              () => toast("No pude deshacerlo.", { variant: "error" }),
            ),
        },
      });
    } catch {
      toast("No pude bloquearlo. Probá de nuevo en un rato.", { variant: "error" });
    } finally {
      blocking.current = false;
    }
  };
  const gapEnd = gap ? new Date(gap.getTime() + SUGGESTION_MIN * 60_000) : null;
  const blockLabel = gap && gapEnd ? `Bloquear de ${shortHour(gap)} a ${shortHour(gapEnd)}` : null;
  const here =
    pick.kind === "error" ? (
      <>
        <p>No pude traer tu agenda.</p>
        <div className="y-hoy-acts">
          <button type="button" className="y-link-btn" onClick={() => agenda.refetch()}>
            Reintentar
          </button>
        </div>
      </>
    ) : pick.kind === "loading" ? (
      // Si puede entrar un paso, se reserva su alto (lo que no va a venir, no).
      <p className={steps.mayStep ? "y-row-sub y-hoy-now-wait" : "y-row-sub"} aria-busy="true">
        Mirando tu día…
      </p>
    ) : pick.kind === "step" ? (
      pick.step === "calendario" ? (
        <CalendarStepNow
          titleRef={nowTitle}
          onDismiss={() => dismissStep("calendario")}
          onConnected={moveFocus}
          onUnavailable={onCalendarDown}
        />
      ) : pick.step === "avisos" ? (
        <PushNudge
          title={STEP_COPY.avisos.title}
          why={STEP_COPY.avisos.why}
          titleRef={nowTitle}
          busy={nudge.busy}
          onAccept={() => void nudge.accept("Listo, avisos prendidos.")}
          onDismiss={() => {
            steps.hush();
            nudge.dismiss();
          }}
        />
      ) : (
        <StepNow
          {...STEP_COPY[pick.step]}
          titleRef={nowTitle}
          onAction={() => chatStep(pick.step as "charlar" | "agendar", startChat, chatMode)}
          onDismiss={() => dismissStep(pick.step)}
        />
      )
    ) : pick.kind === "push" ? (
      // Los avisos, una sola vez y antes que la sugerencia: una propuesta por vez.
      <PushNudge
        titleRef={nowTitle}
        busy={nudge.busy}
        onAccept={() => void nudge.accept()}
        onDismiss={nudge.dismiss}
      />
    ) : pick.kind === "suggestion" ? (
      <>
        <p ref={nowTitle} tabIndex={-1} className="y-hoy-now-title">
          {pick.suggestion.title}
        </p>
        <p className="y-row-sub">
          <span className="y-hoy-why">Por qué:</span> {pick.suggestion.why}
        </p>
        <div className="y-hoy-acts">
          {gap ? (
            <button
              type="button"
              className="y-link-btn"
              disabled={createEvent.isPending}
              onClick={() => accept(pick.suggestion, gap)}
            >
              {blockLabel}
            </button>
          ) : (
            <button
              type="button"
              className="y-link-btn"
              // El título le habla a la persona: queda escrito el pedido, en su voz.
              onClick={() => startChat(chatMode, prepPrompt(pick.suggestion))}
            >
              Charlarlo
            </button>
          )}
          <button
            type="button"
            className="y-link-btn y-hoy-quiet"
            onClick={() => dismiss(pick.suggestion)}
          >
            Ahora no
          </button>
        </div>
      </>
    ) : pick.kind === "advice" ? (
      <>
        <p ref={nowTitle} tabIndex={-1} className="y-hoy-now-title">
          {pick.suggestion.title}
        </p>
        <p className="y-row-sub">
          <span className="y-hoy-why">Por qué:</span> {pick.suggestion.why}
        </p>
        <div className="y-hoy-acts">
          <button
            type="button"
            className="y-link-btn"
            onClick={() => runAdvice(pick.suggestion.mode)}
          >
            {ADVICE[pick.suggestion.mode].label}
          </button>
          <button
            type="button"
            className="y-link-btn y-hoy-quiet"
            onClick={() => dismiss(pick.suggestion)}
          >
            Ahora no
          </button>
        </div>
      </>
    ) : emptyInvite ? (
      // El día vacío invita, con un lugar donde hacerlo (en el celular el campo no está).
      <>
        <p ref={nowTitle} tabIndex={-1}>
          {line}
        </p>
        <div className="y-hoy-acts">
          <button type="button" className="y-link-btn" onClick={() => startChat("productividad")}>
            Agendar algo
          </button>
        </div>
      </>
    ) : (
      <p ref={nowTitle} tabIndex={-1}>
        {line}
      </p>
    );

  // ── Ideas del abanico: las sugerencias que el «Ahora» no muestra, y las fijas. ──
  const shownNow = pick.kind === "suggestion" || pick.kind === "advice" ? pick.suggestion.id : null;
  const otherSuggestions = (suggestions.data ?? []).filter(
    (s) => s.id !== shownNow && !dismissed.has(s.id),
  );
  // Un consejo del día (en el «Ahora» o entre las ideas) ya abre el chat con su pedido:
  // la idea fija con el mismo pedido sobra («Armá la lista de hoy» y «Armar la lista»).
  const advicePrompts = new Set(
    [...(pick.kind === "advice" ? [pick.suggestion] : []), ...otherSuggestions]
      .filter(isAdvice)
      .map((s) => ADVICE[s.mode].prompt)
      .filter(Boolean),
  );
  const ideaCards = [
    ...otherSuggestions.map((s) => ({
      id: s.id,
      title: s.title,
      sub: s.why,
      onClick: () => (isAdvice(s) ? runAdvice(s.mode) : startChat(chatMode, prepPrompt(s))),
    })),
    ...IDEAS.filter((i) => !i.prompt || !advicePrompts.has(i.prompt)).map((i) => ({
      id: i.id,
      title: i.title,
      sub: i.sub,
      onClick: () => startChat(i.mode, i.prompt),
    })),
  ].slice(0, IDEA_CARDS);

  // ── Pendientes ──
  const laterWhen = (t: Task) =>
    t.scheduled_at ? capitalize(relativeDay(new Date(t.scheduled_at), now)) : undefined;
  const onToggle = (t: Task, check: Element | null = null) => {
    const closing = t.status === "pending";
    setClosedHere((prev) => new Set(prev).add(t.id));
    const saved = toggle.mutateAsync(t).then(
      () => true,
      (error: unknown) => {
        notice?.close();
        // Ya no está (lo borró el chat u otra sesión): sale de la lista y no hay qué avisar.
        if (isTaskGone(error)) return false;
        toast(
          closing
            ? "No pude marcarlo como hecho. Volvió como estaba."
            : "No pude reabrirlo. Volvió como estaba.",
          { variant: "error" },
        );
        return false;
      },
    );
    const notice = closing
      ? toast("Listo, pendiente hecho.", {
          action: {
            label: "Deshacer",
            // Recién cuando el cierre llegó: si no, los dos pedidos pueden cruzarse.
            run: () =>
              void saved.then((ok) => {
                if (ok) onToggle({ ...t, status: "done" });
              }),
          },
        })
      : null;
    const rest = list.filter((h) => h.task.id !== t.id);
    if (closing && rest.every((h) => h.task.status === "done")) glint(check, { reduced });
  };
  const addTask = (e: FormEvent) => {
    e.preventDefault();
    const v = draft.trim();
    if (!v) return;
    write("");
    const at = new Date();
    const asked = readReminder(v, at);
    if (asked) {
      const soon = new Date(at);
      soon.setHours(at.getHours() + 1, 0, 0, 0);
      reminderSheet.add({ text: asked.text, at: asked.at ?? soon });
      return;
    }
    const w = parseWhen(v, at);
    // Solo con un día dicho: si no, no se le inventa una fecha.
    const day = w.hasDay ? w.date : null;
    const when = day
      ? scheduledAt({ day: startOfDay(day), time: w.hasTime ? hhmm(day) : null }, at)
      : null;
    const body = {
      title: (day && titleFrom(v, w.used)) || capitalize(v),
      ...(when ? { scheduled_at: isoLocal(when) } : {}),
    };
    // Con la promesa y no con los callbacks de `mutate`: otro alta los desengancharía.
    const send = () =>
      void createTask.mutateAsync(body).then(
        () => {
          // Se va a «Para después»: se dice adónde quedó.
          if (when && dayDiff(when, at) > 0) toast(`Lo sumé para ${relativeDay(when, at)}.`);
        },
        (error: unknown) => {
          // Lo que se esté escribiendo ahora no se pisa.
          const back = field.current?.trim() === "";
          if (back) write(v);
          if (error instanceof NoAnswerError) {
            toast(
              `No sé si se sumó «${body.title}». Fijate en la lista antes de probar de nuevo.`,
              {
                variant: "error",
              },
            );
          } else if (back) {
            toast("No pude sumarlo. Probá de nuevo en un rato.", { variant: "error" });
          } else {
            toast(`No pude sumar «${body.title}».`, {
              variant: "error",
              action: { label: "Reintentar", run: send },
            });
          }
        },
      );
    send();
  };

  const first = next[0];
  /** Con lo de hoy hasta este momento: lo guardado puede ser de antes. */
  const openRecap = () => {
    void recap.refetch();
    setRecapOpen(true);
  };

  // ── Pila: a la noche, el resumen del día adelante; después, lo próximo y lo que viene. ──
  const laterDays = next.filter((e) => dayDiff(e.start, now) > 0 && e !== first);
  const stackEvents = first
    ? [first, ...laterDays, ...next.filter((e) => e !== first && !laterDays.includes(e))]
    : [];
  const night = now.getHours() >= RECAP_HOUR && recap.data !== undefined;
  const stackCards = [
    ...(night
      ? [
          {
            id: "recap",
            meta: "El día",
            title: "Cómo te fue hoy",
            sub: "Tu resumen",
            onClick: openRecap,
          },
        ]
      : []),
    ...stackEvents.slice(0, night ? 2 : 3).map((e) => eventCard(e, now, showEvent, e === first)),
  ];

  return (
    <div className="y-duo y-hoy">
      <div className="y-duo-full y-hoy-head">
        <div className="y-head">
          <p className="y-section-title">{longDate(now)}</p>
          <h1 className="y-title y-rise">
            {greet(localDay)}
            {name ? (
              <>
                , <em>{name}.</em>
              </>
            ) : (
              "."
            )}
          </h1>
        </div>
      </div>

      <div className="y-duo-main">
        {first ? (
          <EventItem
            event={first}
            now={now}
            size="card"
            onOpen={showEvent}
            actions={actionsFor(first)}
          />
        ) : null}
        <Hilo
          label="Tu día"
          events={todays}
          reminders={todaysReminders}
          now={now}
          here={here}
          weave
          onOpenEvent={showEvent}
          actionsFor={actionsFor}
          onToggleReminder={reminderSheet.toggle}
          onOpenReminder={reminderSheet.open}
        />
        {remindersFailed ? (
          <LoadError
            title="No pude traer tus recordatorios."
            onRetry={() => remindersQuery.refetch()}
          />
        ) : null}
        <InstallOffer moment={reminderSheet.created} />
      </div>

      <div className="y-duo-side">
        <section className="y-section" aria-labelledby="y-hoy-tasks-title">
          <h2 id="y-hoy-tasks-title" className="y-section-title">
            Pendientes
          </h2>
          {tasksQuery.isPending ? (
            <Skeleton kind="row" count={3} label="Trayendo tus pendientes…" />
          ) : tasksQuery.isError && !tasksData ? (
            <LoadError title="No pude traer tus pendientes." onRetry={() => tasksQuery.refetch()} />
          ) : list.length === 0 ? (
            <EmptyState
              title="Nada pendiente para hoy."
              action={
                <Button size="sm" onClick={() => addRef.current?.focus()}>
                  Sumar uno
                </Button>
              }
            />
          ) : (
            <TaskList
              aria-labelledby="y-hoy-tasks-title"
              list={list}
              limit={expanded ? list.length : VISIBLE_TASKS}
              later={later}
              onToggle={onToggle}
              onOpen={setOpenTask}
              onDelete={taskRemoval.start}
            />
          )}
          {!expanded && list.length > VISIBLE_TASKS ? (
            <button
              type="button"
              className="y-link-btn y-hoy-more"
              onClick={() => setExpanded(true)}
            >
              Y {list.length - VISIBLE_TASKS} más
            </button>
          ) : null}
          <form className="y-hoy-add" onSubmit={addTask}>
            <KitIcon name="nuevo" />
            <input
              ref={addRef}
              type="text"
              value={draft}
              placeholder="Sumar un pendiente"
              aria-label="Sumar un pendiente"
              autoComplete="off"
              maxLength={200}
              onChange={(e) => write(e.target.value)}
            />
          </form>
          {done.length ? (
            <Disclosure summary={`Hechos hoy · ${done.length}`}>
              <RowList label="Hechos hoy" className="y-hoy-tasks">
                {done.map((t) => (
                  <Row
                    key={t.id}
                    className="y-hoy-task is-done"
                    title={t.title}
                    wrap
                    checked
                    onClick={() => onToggle(t)}
                  />
                ))}
              </RowList>
            </Disclosure>
          ) : null}
        </section>
        <div className="y-hoy-fin">
          {allDone ? <p className="y-fin">Eso es todo por hoy.</p> : null}
          {recap.data ? (
            // A la noche es la carta de adelante de la pila: desde 1320 px el panel no
            // la repite (today.css). Sin pila, es este enlace.
            <button
              type="button"
              className={night ? "y-link-btn y-hoy-recap is-in-stack" : "y-link-btn y-hoy-recap"}
              onClick={openRecap}
            >
              Cómo te fue hoy
            </button>
          ) : null}
        </div>
        {later.length ? (
          <section className="y-section y-hoy-later" aria-labelledby="y-hoy-later-title">
            <h2 id="y-hoy-later-title" className="y-section-title">
              Para después
            </h2>
            <RowList aria-labelledby="y-hoy-later-title">
              {later.slice(0, VISIBLE_LATER).map((t) => (
                <Row key={t.id} title={t.title} sub={laterWhen(t)} onClick={() => setOpenTask(t)} />
              ))}
            </RowList>
            {later.length > VISIBLE_LATER ? (
              <button
                type="button"
                className="y-link-btn y-hoy-more"
                aria-haspopup="dialog"
                onClick={() => setLaterOpen(true)}
              >
                Y {later.length - VISIBLE_LATER} más
              </button>
            ) : null}
          </section>
        ) : null}
        {aboutPending ? (
          <Row
            href={ABOUT_PATH}
            title="Contame de vos"
            sub="Así te conozco mejor."
            trailing={<KitIcon name="flecha" size={18} />}
          />
        ) : null}
      </div>

      {/* La sugerencia vive en el «Ahora» del hilo y «Cómo te fue hoy», en el panel o en
          la pila: el rincón no los repite (un dato, una vez en pantalla). Sin «Un rato
          de foco»: la cuarta fila de atajos sobraba en Hoy; queda en el rincón de Agenda. */}
      {/* En el riel, el verbo de Hoy: el campo de pendientes queda al pie de la lista. */}
      <RailActions
        actions={[
          {
            id: "pendiente",
            label: "Sumar un pendiente",
            icon: "nuevo",
            onClick: () => addRef.current?.focus(),
          },
        ]}
      />
      <FrameSlot name="corner">
        <CornerChips
          title="Pedile a Ynara"
          chips={[
            // Siempre tres chips (el rincón no cambia de alto): se cambian, no se sacan.
            // Con el día vacío, «¿Qué tengo hoy?» ya está contestado en el «Ahora».
            nothingToday
              ? {
                  id: "consulta",
                  label: "¿Qué tengo mañana?",
                  onClick: () => startChat(chatMode, "¿Qué tengo mañana?", { send: true }),
                }
              : {
                  id: "consulta",
                  label: "¿Qué tengo hoy?",
                  onClick: () => startChat(chatMode, "¿Qué tengo hoy?", { send: true }),
                },
            { id: "hablar", label: "Hablar", primary: true, onClick: () => openVoice() },
            // Con «Agendá lo próximo» o «Agendar algo» en el «Ahora», el rincón no ofrece
            // otra puerta para lo mismo: ofrece la guía (buscar ya está en la columna).
            (pick.kind === "step" && pick.step === "agendar") || emptyInvite
              ? { id: "atajo", label: "Cómo usar Ynara", onClick: () => setGuideOpen(true) }
              : {
                  id: "atajo",
                  label: "Recordame algo",
                  onClick: () => startChat(reminderMode(chatMode), "Recordame "),
                },
          ]}
        />
      </FrameSlot>
      <FrameSlot name="stack">
        {stackCards.length ? (
          <StackCards memoryKey="hoy-proximo" label="Lo que viene" cards={stackCards} />
        ) : null}
      </FrameSlot>
      {/* El abanico nunca queda vacío: «Para después» si hay pendientes de otro día; si
          no, los recordatorios que vienen (los de hoy ya están en el hilo); y sin ninguno,
          ideas para hacer con Ynara (las sugerencias que el «Ahora» no muestra y, para
          completar, las fijas). */}
      <FrameSlot name="fan">
        {/* Hasta saber si hay pendientes o recordatorios, nada: así no salta de ideas a
            «Para después». Si alguno falla, quedan las ideas (siempre son verdad). */}
        {tasksQuery.isPending || remindersQuery.isPending ? null : later.length ? (
          <FanCards
            title="Para después"
            cards={[
              ...later.slice(0, later.length > FAN_CARDS ? FAN_CARDS - 1 : FAN_CARDS).map((t) => ({
                id: t.id,
                title: t.title,
                sub: laterWhen(t),
                onClick: () => setOpenTask(t),
              })),
              ...(later.length > FAN_CARDS
                ? [
                    {
                      id: "mas",
                      title: `Y ${later.length - FAN_CARDS + 1} más`,
                      onClick: () => setLaterOpen(true),
                    },
                  ]
                : []),
            ]}
          />
        ) : remindersAfter.length ? (
          // Sin botón de «pedir uno»: el rincón ya tiene «Recordame algo».
          <FanCards
            title="Recordatorios"
            cards={remindersAfter.slice(0, 4).map((r) => ({
              id: r.id,
              title: r.text,
              sub: capitalize(formatWhen(r.at, now)),
              onClick: () => reminderSheet.open(r),
            }))}
          />
        ) : (
          <FanCards title="Ideas para hoy" cards={ideaCards} />
        )}
      </FrameSlot>

      <TaskSheet
        task={openTask}
        now={now}
        onClose={closeTask}
        onDelete={(t) => taskRemoval.start(t)}
      />
      <DragSheet
        open={laterOpen}
        onClose={() => setLaterOpen(false)}
        title="Para después"
        className="y-hoy-sheet"
      >
        <RowList label="Para después">
          {later.map((t) => (
            <Row
              key={t.id}
              title={t.title}
              sub={laterWhen(t)}
              wrap
              onClick={() => {
                setLaterOpen(false);
                setOpenTask(t);
              }}
            />
          ))}
        </RowList>
      </DragSheet>
      <EventSheet
        event={openEvent}
        start={eventView}
        now={now}
        day={openDay}
        onClose={() => setOpenEvent(null)}
        onDelete={(e) => {
          setOpenEvent(null);
          removeEvent(e);
        }}
        hidden={eventRemoval.hidden}
      />
      <ReminderSheet {...reminderSheet.sheet} />
      <DayRecapSheet
        open={recapOpen}
        recap={recap.data}
        onClose={() => setRecapOpen(false)}
        onTalk={() => {
          setRecapOpen(false);
          startChat(chatMode);
        }}
      />
      <GuideSheet open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}
