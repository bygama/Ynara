import type { Mode, Suggestion } from "@ynara/shared-schemas";
import type { DayEvent, DayReminder } from "@/features/agenda/nuevo/day";
import { shortHour } from "@/features/agenda/nuevo/time";

/**
 * Qué va en el «Ahora» del hilo de Hoy (DESIGN.md §8): una sola propuesta por vez.
 * Todo lo que decide está acá, sin React, para probarlo con las señales a mano.
 */

/** Los primeros pasos de una cuenta nueva, en el orden en que se ofrecen. */
export const FIRST_STEPS = ["charlar", "agendar", "calendario", "avisos"] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];

/**
 * Lo que dicen los datos reales de un paso: `pending` (no lo hizo y se puede),
 * `done` (ya está), `na` (no aplica acá, o no se pudo saber) o `null` (todavía no
 * llegó el dato).
 */
export type StepSignal = "pending" | "done" | "na" | null;
export type StepSignals = Record<FirstStep, StepSignal>;

/** Lo que guarda el dispositivo de cada paso: hecho alguna vez, o «Ahora no». */
export type StepMemo = Partial<Record<FirstStep, "done" | "no">>;

/**
 * Cuántos días de la cuenta se ofrecen los primeros pasos. Pasado ese plazo, quien no
 * los hizo ya encontró su manera de usar Ynara, y Hoy vuelve a lo de siempre (los
 * avisos cuando hay algo por delante, las sugerencias y los consejos). Se cuenta
 * desde `created_at`, que viene del servidor: igual en todos los dispositivos, y una
 * cuenta vieja nunca los ve.
 */
export const FIRST_STEPS_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Si la cuenta está en sus primeros días. `null`: todavía no se sabe. */
export function inFirstDays(createdAt: string | null | undefined, now: Date): boolean | null {
  if (createdAt === undefined) return null;
  if (createdAt === null) return false;
  const born = Date.parse(createdAt);
  if (!Number.isFinite(born)) return false;
  return now.getTime() - born < FIRST_STEPS_DAYS * DAY_MS;
}

/**
 * El paso que toca: el primero, en orden, que no está hecho ni descartado y se puede
 * hacer. Mientras el dato de un paso anterior no llega, no se salta al siguiente
 * (`deciding`): así no aparece un paso que enseguida se cambia.
 */
export function pickFirstStep(
  signals: StepSignals,
  memo: StepMemo,
): { step: FirstStep | null; deciding: boolean } {
  for (const step of FIRST_STEPS) {
    if (memo[step]) continue;
    const signal = signals[step];
    if (signal === null) return { step: null, deciding: true };
    if (signal === "pending") return { step, deciding: false };
  }
  return { step: null, deciding: false };
}

/**
 * Una sugerencia del backend es «para preparar» un pendiente con horario («Preparate
 * para X», sin modo) o un consejo del día por modo (con modo). Hoy el único rasgo que
 * las separa es el modo: si el backend suma un campo que lo diga, se usa ese.
 */
export function isAdvice(s: Suggestion): s is Suggestion & { mode: Mode } {
  return s.mode !== null;
}

export type NowPick =
  | { kind: "error" }
  | { kind: "loading" }
  | { kind: "step"; step: FirstStep }
  | { kind: "push" }
  | { kind: "suggestion"; suggestion: Suggestion }
  | { kind: "advice"; suggestion: Suggestion & { mode: Mode } }
  | { kind: "line" };

/**
 * El orden del «Ahora»: lo que falla o carga; el primer paso de una
 * cuenta nueva, salvo que algo esté pasando o empiece dentro de una hora (el «Ahora»
 * marca el presente); la propuesta de avisos (una sola vez, con algo por delante); la
 * sugerencia para preparar un pendiente; el consejo del día, solo si hoy no queda nada
 * con hora (lo concreto del día le gana a lo genérico); y, sin nada de eso, la frase
 * del momento. Después de un «Ahora no» a un paso (`quiet`, hasta mañana), ni pasos ni
 * avisos: decir que no no se paga con otro pedido, pero tampoco con la ayuda concreta.
 */
export function pickNow(input: {
  agendaError: boolean;
  agendaReady: boolean;
  firstStep: { step: FirstStep | null; deciding: boolean };
  push: { show: boolean; deciding: boolean };
  suggestions: readonly Suggestion[];
  dismissed: ReadonlySet<string>;
  /** Hoy no queda nada con hora por delante ni en curso (eventos ni recordatorios). */
  dayFree: boolean;
  /** Algo está pasando o empieza dentro de una hora. */
  busyNow: boolean;
  /** En esta visita ya se dijo «Ahora no» a un paso. */
  quiet: boolean;
}): NowPick {
  if (input.agendaError) return { kind: "error" };
  // La calma de un «Ahora no» calla los pasos y los avisos, no la ayuda concreta del día.
  const firstStep = input.quiet ? { step: null, deciding: false } : input.firstStep;
  const push = input.quiet ? { show: false, deciding: false } : input.push;
  if (!input.agendaReady || firstStep.deciding) return { kind: "loading" };
  if (firstStep.step && !input.busyNow) return { kind: "step", step: firstStep.step };
  if (push.deciding) return { kind: "loading" };
  if (push.show) return { kind: "push" };
  const open = input.suggestions.filter((s) => !input.dismissed.has(s.id));
  const prep = open.find((s) => !isAdvice(s));
  if (prep) return { kind: "suggestion", suggestion: prep };
  const advice = input.dayFree ? open.find(isAdvice) : undefined;
  if (advice) return { kind: "advice", suggestion: advice };
  return { kind: "line" };
}

/**
 * Si puede entrar un paso, antes de que llegue la red (para reservar su alto): alguno
 * sin hecho ni descartado que la última vez no quedó sin aplicar. Es una predicción; lo
 * que se muestra lo decide `pickFirstStep` con los datos.
 */
export function mayShowStep(memo: StepMemo, lastNa: readonly FirstStep[]): boolean {
  return FIRST_STEPS.some((step) => !memo[step] && !lastNa.includes(step));
}

/**
 * La frase del «Ahora» sin nada para proponer: lo que pasa en este momento, siempre
 * verdad sobre el hilo de al lado. A diferencia de `nowLine` (Agenda), cuenta también
 * los recordatorios y no repite el nombre de lo que está en curso: «libre hasta» toma lo primero que viene, evento o recordatorio, y
 * «ya pasó todo» sale solo si no queda nada de ninguno.
 */
export function nowPhrase(
  todays: readonly DayEvent[],
  reminders: readonly DayReminder[],
  now: Date,
): string {
  const timed = todays.filter((e) => !e.allDay);
  // Lo que está en curso ya es la fila de arriba en el hilo: no se repite el nombre.
  const live = timed.find((e) => e.start <= now && now < e.end);
  if (live) return `Hasta las ${shortHour(live.end)}.`;
  const ahead = [
    ...timed.filter((e) => e.start > now).map((e) => e.start),
    ...reminders.filter((r) => !r.done && r.at > now).map((r) => r.at),
  ].sort((a, b) => a.getTime() - b.getTime());
  if (ahead[0]) return `Tenés libre hasta las ${shortHour(ahead[0])}.`;
  if (timed.length || reminders.length) return "Ya pasó todo lo de hoy.";
  return todays.length ? "Nada con hora por hoy." : "Hoy no tenés nada agendado.";
}
