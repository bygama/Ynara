import type { Task } from "@ynara/shared-schemas";
import { dayDiff, hhmm, relativeDay, startOfDay } from "@/features/agenda/nuevo/time";
import { atWhen, type WhenValue, whenOfDate } from "@/features/agenda/nuevo/WhenField";

/**
 * Los pendientes de Hoy en el diseño nuevo (plan del 12/12, «Se queda en el
 * cliente»: «Para después» y vencidos). Hoy es finito: lo de hoy, lo que quedó
 * de días anteriores y lo importante; lo que tiene fecha más adelante va a «Para
 * después».
 */

export type HoyTask = {
  task: Task;
  /** Tenía fecha de un día que ya pasó y sigue pendiente. */
  overdue: boolean;
  important: boolean;
  /** La línea chica debajo del título, o `null`. */
  meta: string | null;
};

const at = (t: Task) => (t.scheduled_at ? new Date(t.scheduled_at) : null);

function meta(t: Task, now: Date): string | null {
  const when = at(t);
  const parts: string[] = [];
  if (t.priority === "alta") parts.push("Lo importante");
  if (when && t.status === "pending" && dayDiff(when, now) < 0) {
    parts.push(`Pendiente desde ${relativeDay(when, now)}`);
  } else if (when && dayDiff(when, now) === 0) {
    parts.push(hhmm(when));
  }
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Parte los pendientes en los de Hoy (en el orden en que se muestran), los de «Para
 * después» y los hechos hoy. Lo que se cierra en esta visita (`closedHere`) queda en la
 * lista, tachado; lo de antes va aparte, para poder reabrirlo.
 */
export function splitTasks(
  tasks: readonly Task[],
  now: Date,
  closedHere: ReadonlySet<string> = new Set(),
): { today: HoyTask[]; later: Task[]; done: Task[] } {
  const today: HoyTask[] = [];
  const later: Task[] = [];
  const done: Task[] = [];
  for (const t of tasks) {
    const when = at(t);
    const diff = when ? dayDiff(when, now) : 0;
    if (t.status === "pending" && diff > 0) {
      later.push(t);
      continue;
    }
    if (t.status === "done" && !closedHere.has(t.id)) {
      const closed = t.completed_at ? new Date(t.completed_at) : when;
      if (closed && dayDiff(closed, now) === 0) done.push(t);
      continue;
    }
    today.push({
      task: t,
      overdue: t.status === "pending" && diff < 0,
      important: t.priority === "alta",
      meta: meta(t, now),
    });
  }
  // Con un orden puesto a mano manda ese; los nuevos, sin lugar todavía, van al final.
  const byHand = tasks.some((t) => t.status === "pending" && typeof t.position === "number");
  const place = (h: HoyTask) => h.task.position ?? Number.POSITIVE_INFINITY;
  const rank = (h: HoyTask) => (h.important ? 0 : h.overdue ? 1 : at(h.task) ? 2 : 3);
  today.sort((a, b) => {
    const closed = Number(a.task.status === "done") - Number(b.task.status === "done");
    if (closed) return closed;
    if (byHand && place(a) !== place(b)) return place(a) - place(b);
    // En el mismo lugar (uno que se reabrió), por hora: como los ordena el backend.
    const r = byHand && place(a) < Number.POSITIVE_INFINITY ? 0 : rank(a) - rank(b);
    if (r) return r;
    const hour = (at(a.task)?.getTime() ?? 0) - (at(b.task)?.getTime() ?? 0);
    return hour || a.task.id.localeCompare(b.task.id);
  });
  later.sort((a, b) => (at(a)?.getTime() ?? 0) - (at(b)?.getTime() ?? 0));
  done.sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  return { today, later, done };
}

/** `list` con los pendientes en el orden de `ids`; los que no están y los hechos, al final. */
export function inOrder(list: readonly HoyTask[], ids: readonly string[]): HoyTask[] {
  const place = (h: HoyTask) => {
    if (h.task.status === "done") return Number.POSITIVE_INFINITY;
    const i = ids.indexOf(h.task.id);
    return i < 0 ? ids.length : i;
  };
  return [...list].sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
}

/** Cuándo es un pendiente, para el campo: sin fecha es «hoy», sin hora. */
export function whenOf(t: Task, now: Date): WhenValue {
  const when = at(t);
  return when ? whenOfDate(when) : { day: startOfDay(now), time: null };
}

/** La fecha de lo elegido: hoy sin hora no lleva; otro día sin hora, a las 9. */
export function scheduledAt(when: WhenValue, now: Date): Date | null {
  if (when.time === null && dayDiff(when.day, now) === 0) return null;
  return atWhen({ ...when, time: when.time ?? "09:00" });
}
