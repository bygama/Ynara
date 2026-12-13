import type { Task } from "@ynara/shared-schemas";
import { addDays, dayDiff, hhmm, relativeDay } from "@/features/agenda/nuevo/time";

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
 * Parte los pendientes en los de Hoy (en el orden en que se muestran) y los de
 * «Para después». Los hechos sin fecha solo se ven si se cerraron en esta visita
 * (`closedHere`): si no, la lista de Hoy crecería para siempre con lo ya hecho.
 */
export function splitTasks(
  tasks: readonly Task[],
  now: Date,
  closedHere: ReadonlySet<string> = new Set(),
): { today: HoyTask[]; later: Task[] } {
  const today: HoyTask[] = [];
  const later: Task[] = [];
  for (const t of tasks) {
    const when = at(t);
    const diff = when ? dayDiff(when, now) : 0;
    if (t.status === "pending" && diff > 0) {
      later.push(t);
      continue;
    }
    if (t.status === "done" && (when ? diff !== 0 : !closedHere.has(t.id))) continue;
    today.push({
      task: t,
      overdue: t.status === "pending" && diff < 0,
      important: t.priority === "alta",
      meta: meta(t, now),
    });
  }
  const rank = (h: HoyTask) => (h.important ? 0 : h.overdue ? 1 : at(h.task) ? 2 : 3);
  today.sort((a, b) => {
    const done = Number(a.task.status === "done") - Number(b.task.status === "done");
    if (done) return done;
    const r = rank(a) - rank(b);
    if (r) return r;
    return (at(a.task)?.getTime() ?? 0) - (at(b.task)?.getTime() ?? 0);
  });
  later.sort((a, b) => (at(a)?.getTime() ?? 0) - (at(b)?.getTime() ?? 0));
  return { today, later };
}

export type When = "hoy" | "manana" | "semana";

/** Qué chip de «Para» corresponde a la fecha del pendiente (`null`: otro día). */
export function whenOf(t: Task, now: Date): When | null {
  const when = at(t);
  if (!when) return "hoy";
  const d = dayDiff(when, now);
  if (d <= 0) return "hoy";
  if (d === 1) return "manana";
  if (d === 7) return "semana";
  return null;
}

/**
 * La fecha nueva al pasarlo: hoy conserva la hora que tenía (o queda sin hora si
 * no tenía), mañana y la semana que viene arrancan a las 9.
 */
export function scheduleFor(when: When, t: Task, now: Date): Date | null {
  if (when === "hoy") {
    const prev = at(t);
    if (!prev) return null;
    const d = new Date(now);
    d.setHours(prev.getHours(), prev.getMinutes(), 0, 0);
    return d;
  }
  const d = addDays(now, when === "manana" ? 1 : 7);
  d.setHours(9, 0, 0, 0);
  return d;
}
