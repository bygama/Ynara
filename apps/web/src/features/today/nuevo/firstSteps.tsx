"use client";

import { useQuery } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { api } from "@ynara/core/api";
import { useGoogleCalendarStatus } from "@ynara/core/features/integrations";
import type { ChatRequestMode } from "@ynara/shared-schemas";
import { type Ref, useEffect, useState } from "react";
import { z } from "zod";
import { useToast } from "@/components/kit/ToastStack";
import { importedToast } from "@/features/agenda/nuevo/CalendarInvite";
import { useChatStore } from "@/features/chat/store";
import { useGoogleCalendarConnect } from "@/features/integrations/useGoogleCalendarConnect";
import type { NudgeStatus } from "@/features/push/PushNudge";
import { env } from "@/lib/env";
import {
  FIRST_STEPS,
  type FirstStep,
  mayShowStep,
  pickFirstStep,
  type StepMemo,
  type StepSignal,
  type StepSignals,
} from "./ahora";

/** Lo que guarda el dispositivo de los primeros pasos, por cuenta. */
export const STEPS_KEY = "ynara.hoy.pasos";
/** El día (local) en que se dijo «Ahora no» a un paso: ese día el «Ahora» no pide más. */
export const HUSH_KEY = "ynara.hoy.pasos.calma";
/** Los pasos que la última vez no aplicaban: solo para predecir si se reserva el alto. */
export const NA_KEY = "ynara.hoy.pasos.na";

export function readStepMemo(raw: string | null): StepMemo {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: StepMemo = {};
    for (const step of FIRST_STEPS) {
      const v = (parsed as Record<string, unknown>)[step];
      if (v === "done" || v === "no") out[step] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function load(userId: string): StepMemo {
  try {
    return readStepMemo(window.localStorage.getItem(`${STEPS_KEY}:${userId}`));
  } catch {
    return {};
  }
}

function loadHush(userId: string): string | null {
  try {
    return window.localStorage.getItem(`${HUSH_KEY}:${userId}`);
  } catch {
    return null;
  }
}

function storeHush(userId: string, day: string): void {
  try {
    window.localStorage.setItem(`${HUSH_KEY}:${userId}`, day);
  } catch {
    // Sin almacenamiento, la calma dura lo que la pantalla: no es grave.
  }
}

/** Lee la lista de pasos sin aplicar; lo que no es un paso conocido se ignora. */
export function readNaHint(raw: string | null): FirstStep[] {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? FIRST_STEPS.filter((step) => parsed.includes(step)) : [];
  } catch {
    return [];
  }
}

function loadNa(userId: string): FirstStep[] {
  try {
    return readNaHint(window.localStorage.getItem(`${NA_KEY}:${userId}`));
  } catch {
    return [];
  }
}

function storeNa(userId: string, steps: readonly FirstStep[]): void {
  try {
    window.localStorage.setItem(`${NA_KEY}:${userId}`, JSON.stringify(steps));
  } catch {
    // Sin almacenamiento, se reserva el alto de más: no es grave.
  }
}

function store(userId: string, memo: StepMemo): void {
  try {
    window.localStorage.setItem(`${STEPS_KEY}:${userId}`, JSON.stringify(memo));
  } catch {
    // Sin almacenamiento, el paso vuelve la próxima vez: no es grave.
  }
}

/**
 * `GET /v1/sessions` (`SessionListPage`): de la página solo importa `total`, el
 * conteo completo de sesiones de la persona en el backend.
 */
const SessionTotalSchema = z.object({ total: z.number().int().nonnegative() });

/**
 * Si la persona ya charló con Ynara en cualquier dispositivo: el backend abre la
 * sesión con el primer turno, así que `total > 0` es «ya mandó algo». Sin reintentos:
 * el error se toma como «no se sabe» y el paso se saltea.
 */
export function useSessionTotal(enabled: boolean) {
  return useQuery({
    queryKey: [...qk.sessions.all(), "total"],
    queryFn: async () =>
      SessionTotalSchema.parse(await api.get<unknown>("/v1/sessions?limit=1")).total,
    enabled,
    retry: false,
  });
}

/** Una consulta como señal de un paso: el error no afirma nada y saltea el paso. */
function querySignal<T>(
  q: { isError: boolean; data: T | undefined },
  done: (d: T) => boolean,
): StepSignal {
  if (q.isError) return "na";
  if (q.data === undefined) return null;
  return done(q.data) ? "done" : "pending";
}

/** Si ya hubo una respuesta de Ynara en este dispositivo (sin esperar al servidor). */
function useRepliedHere(): boolean {
  return useChatStore((s) =>
    Object.values(s.messages).some((list) =>
      list.some((m) => m.role === "assistant" && m.status === "done" && m.text.length > 0),
    ),
  );
}

/**
 * Los primeros pasos de una cuenta nueva (DESIGN.md §8, Hoy): cuál toca, leído de los
 * datos reales. Cada paso se da por hecho solo con el dato (hay una charla, hay un
 * evento o un recordatorio, el calendario está conectado, los avisos llegan) y
 * eso queda guardado en el dispositivo: un evento que ya pasó no lo vuelve a abrir.
 * «Ahora no» lo descarta para siempre en este dispositivo. `active` en `false` (cuenta
 * con más de dos semanas, o sin saberlo) no consulta nada.
 */
export function useFirstSteps(input: {
  active: boolean;
  userId: string | undefined;
  /** Eventos o recordatorios: `null` mientras no llegan. */
  planned: StepSignal;
  push: NudgeStatus;
  /** Hay un recordatorio o un evento por delante (los avisos tienen de qué avisar). */
  upcoming: boolean;
  /** Google no cargó en esta visita: el paso del calendario no tendría botón que ande. */
  calendarDown: boolean;
  /** El día local de hoy (`2026-12-13`): la calma de un «Ahora no» dura hasta mañana. */
  day: string;
}) {
  const { active, userId, day } = input;
  const [hushed, setHushed] = useState<string | null>(null);
  const quiet = (hushed ?? (userId ? loadHush(userId) : null)) === day;
  const [memos, setMemos] = useState<Record<string, StepMemo>>({});
  const memo: StepMemo = userId ? (memos[userId] ?? load(userId)) : {};
  const save = (next: StepMemo) => {
    if (!userId) return;
    store(userId, next);
    setMemos((prev) => ({ ...prev, [userId]: next }));
  };
  // El permiso del navegador se pide cuando hay de qué avisar: si se rechaza en frío,
  // queda bloqueado para siempre.
  const somethingToNotify = input.upcoming || input.planned === "done" || memo.agendar === "done";
  const replied = useRepliedHere();
  const sessions = useSessionTotal(active && !replied);
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const calendar = useGoogleCalendarStatus({ enabled: active && Boolean(clientId) });

  const signals: StepSignals = {
    charlar: replied ? "done" : querySignal(sessions, (total) => total > 0),
    agendar: input.planned,
    calendario:
      !clientId || input.calendarDown
        ? "na"
        : calendar.isError
          ? "na"
          : !calendar.data
            ? null
            : !calendar.data.available
              ? "na"
              : calendar.data.connected || calendar.data.status === "revoked"
                ? "done"
                : "pending",
    // Contestada o vencida, la propuesta de avisos no vuelve (es la misma del «Ahora»).
    avisos:
      input.push === "on"
        ? "done"
        : input.push === "closed" || input.push === "na" || !somethingToNotify
          ? "na"
          : input.push === "offer"
            ? "pending"
            : null,
  };

  // Lo hecho queda hecho: se guarda la primera vez que el dato lo dice.
  const newlyDone = active
    ? FIRST_STEPS.filter((s) => signals[s] === "done" && memo[s] !== "done")
    : [];
  const doneKey = newlyDone.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `doneKey` resume los pasos que cambian; `memo` y `save` se leen frescos.
  useEffect(() => {
    if (!doneKey || !userId) return;
    const next = { ...load(userId) };
    for (const s of doneKey.split(",") as FirstStep[]) next[s] = "done";
    save(next);
  }, [doneKey, userId]);

  // Lo que hoy se sabe que no aplica queda anotado para la próxima carga: así no se
  // reserva el alto de un paso que no va a venir. Lo que aún no se sabe no se toca.
  const naKey = active
    ? FIRST_STEPS.map((s) => (signals[s] === null ? "?" : signals[s] === "na" ? "1" : "0")).join("")
    : "";
  useEffect(() => {
    if (!naKey || !userId) return;
    const prev = loadNa(userId);
    const next = FIRST_STEPS.filter((s, i) =>
      naKey[i] === "?" ? prev.includes(s) : naKey[i] === "1",
    );
    if (next.join() !== prev.join()) storeNa(userId, next);
  }, [naKey, userId]);

  const picked = active ? pickFirstStep(signals, memo) : { step: null, deciding: false };
  /** Después de un «Ahora no» a un paso, el «Ahora» no pide nada más por hoy. */
  const hush = () => {
    if (userId) storeHush(userId, day);
    setHushed(day);
  };
  return {
    ...picked,
    quiet,
    /** Puede entrar un paso: cuenta nueva, sin calma y con alguno que todavía puede aplicar. */
    mayStep: active && !quiet && mayShowStep(memo, userId ? loadNa(userId) : []),
    hush,
    dismiss: (step: FirstStep) => {
      save({ ...memo, [step]: "no" });
      hush();
    },
  };
}

/** Lo que dice cada paso: la propuesta, su porqué y la acción. */
export const STEP_COPY: Record<
  Exclude<FirstStep, "calendario" | "avisos">,
  { title: string; why: string; action: string }
> &
  Record<"calendario" | "avisos", { title: string; why: string }> = {
  charlar: {
    title: "Contame cómo es tu semana",
    why: "Así empiezo a conocerte.",
    action: "Empezar a charlar",
  },
  agendar: {
    title: "Agendá lo próximo que tengas",
    why: "Me lo decís como te sale.",
    action: "Agendar",
  },
  calendario: {
    title: "Traé tu Google Calendar",
    why: "Leo tus eventos para mostrártelos en Hoy y en Agenda y tenerlos en cuenta cuando charlamos. No escribo nada en Google, y lo desconectás cuando quieras.",
  },
  avisos: {
    title: "¿Te aviso a la hora?",
    why: "Te llegan como notificación.",
  },
};

type StepProps = {
  titleRef?: Ref<HTMLParagraphElement>;
  onDismiss: () => void;
};

/** Un paso con la forma de una sugerencia del «Ahora»: propuesta, porqué y dos salidas. */
export function StepNow({
  title,
  why,
  action,
  onAction,
  titleRef,
  onDismiss,
}: StepProps & { title: string; why: string; action: string; onAction: () => void }) {
  return (
    <>
      <p ref={titleRef} tabIndex={-1} className="y-hoy-now-title">
        {title}
      </p>
      <p className="y-row-sub">
        <span className="y-hoy-why">Por qué:</span> {why}
      </p>
      <div className="y-hoy-acts">
        <button type="button" className="y-link-btn" onClick={onAction}>
          {action}
        </button>
        <button type="button" className="y-link-btn y-hoy-quiet" onClick={onDismiss}>
          Ahora no
        </button>
      </div>
    </>
  );
}

/**
 * Charlar y agendar abren el chat vacío: lo que se escribe lo escribe la persona (nunca
 * un mensaje a su nombre). Agendar va en Productividad: los demás modos no agendan.
 */
export function chatStep(
  step: "charlar" | "agendar",
  start: (mode: ChatRequestMode) => void,
  chatMode: ChatRequestMode,
) {
  start(step === "agendar" ? "productividad" : chatMode);
}

/**
 * Conectar Google Calendar desde el «Ahora», con el mismo flujo que Vos: el cliente de
 * Google se arma al montar (el popup tiene que abrirse dentro del toque), así que el
 * botón espera a que esté listo. Conectado, el paso se va solo con el estado nuevo.
 */
export function CalendarStepNow({
  titleRef,
  onDismiss,
  onConnected,
  onUnavailable,
}: StepProps & { onConnected: () => void; onUnavailable: () => void }) {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";
  const toast = useToast();
  const google = useGoogleCalendarConnect({
    clientId,
    onConnected: (next) => {
      onConnected();
      toast(importedToast(next.imported_count));
    },
  });
  // Si Google no carga (bloqueador, sin red), el botón no andaría nunca: el paso se va.
  const failedToLoad = !google.ready && google.message !== null;
  useEffect(() => {
    if (failedToLoad) onUnavailable();
  }, [failedToLoad, onUnavailable]);
  const waiting = !google.ready || google.busy;
  const copy = STEP_COPY.calendario;
  return (
    <>
      <p ref={titleRef} tabIndex={-1} className="y-hoy-now-title">
        {copy.title}
      </p>
      <p className="y-row-sub">
        <span className="y-hoy-why">Por qué:</span> {copy.why}
      </p>
      <p className="y-row-sub">
        Si Google te avisa que la app no está verificada, elegí seguir: es normal por ahora.
      </p>
      {/* Si Google no cargó, el paso se va enseguida: no se anuncia algo que no queda. */}
      {google.message && !failedToLoad ? (
        <p role="alert" className="y-field-error">
          {google.message}
        </p>
      ) : null}
      <div className="y-hoy-acts">
        <button
          type="button"
          className="y-link-btn"
          // Mientras Google carga o guarda, no responde pero conserva el foco.
          aria-disabled={waiting || undefined}
          onClick={() => {
            if (!waiting) google.connect();
          }}
        >
          {google.saving
            ? "Conectando…"
            : google.phase === "retry"
              ? "Terminar de conectar"
              : "Conectar Google"}
        </button>
        <button type="button" className="y-link-btn y-hoy-quiet" onClick={onDismiss}>
          Ahora no
        </button>
      </div>
    </>
  );
}
