import type { ChatSessionMeta } from "./store";

/**
 * Las conversaciones agrupadas por cuándo se tocaron por última vez, en la
 * hora del navegador: «Fijadas» arriba de todo (sea cual sea su día), después
 * «Hoy», «Ayer», «Esta semana» (los cinco días antes de ayer) y, de ahí para
 * atrás, un grupo por mes («Noviembre»; de otro año, «Noviembre de 2025»).
 * Dentro de cada grupo, la más reciente primero; un grupo vacío no existe.
 *
 * Cada fila trae su dato de cuándo, sin repetir el del grupo: la hora en «Hoy»
 * y «Ayer», el día de la semana en «Esta semana», el día del mes en los meses.
 * En «Fijadas», que no dice el día, la fila lo dice entero.
 */

export type ConversationItem = { session: ChatSessionMeta; when: string };
export type ConversationGroup = { title: string; items: ConversationItem[] };

const DAY_MS = 24 * 60 * 60 * 1000;

const TIME = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const WEEKDAY = new Intl.DateTimeFormat("es-AR", { weekday: "short" });
const DAY_MONTH = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "short" });
const MONTH = new Intl.DateTimeFormat("es-AR", { month: "long" });

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Sin el punto de las abreviaturas («lun.» → «lun»). */
function bare(text: string): string {
  return text.replaceAll(".", "");
}

/** Cuántos días de calendario hay entre `then` y `now` (0 si `then` es hoy o después). */
function daysAgo(then: number, now: number): number {
  const a = new Date(then);
  const b = new Date(now);
  const start = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const end = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(0, Math.round((end - start) / DAY_MS));
}

function monthTitle(then: number, now: number): string {
  const date = new Date(then);
  const month = capitalize(MONTH.format(date));
  return date.getFullYear() === new Date(now).getFullYear()
    ? month
    : `${month} de ${date.getFullYear()}`;
}

/** El grupo de una conversación no fijada. */
function groupOf(then: number, now: number): string {
  const days = daysAgo(then, now);
  if (days === 0) return "Hoy";
  if (days === 1) return "Ayer";
  if (days < 7) return "Esta semana";
  return monthTitle(then, now);
}

/** El dato de cuándo de una fila, según su grupo. */
function whenIn(group: string, then: number, now: number): string {
  const date = new Date(then);
  const days = daysAgo(then, now);
  if (group === "Fijadas") {
    if (days === 0) return TIME.format(date);
    if (days === 1) return "Ayer";
  }
  if (days <= 1) return TIME.format(date);
  if (days < 7) return capitalize(bare(WEEKDAY.format(date)));
  // En un grupo de mes, el mes ya lo dice el grupo: solo el día.
  return group === "Fijadas" ? bare(DAY_MONTH.format(date)) : String(date.getDate());
}

export function groupConversations(
  sessions: readonly ChatSessionMeta[],
  now: number,
): ConversationGroup[] {
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const groups: ConversationGroup[] = [];
  const byTitle = new Map<string, ConversationGroup>();
  const add = (title: string, session: ChatSessionMeta) => {
    let group = byTitle.get(title);
    if (!group) {
      group = { title, items: [] };
      byTitle.set(title, group);
      groups.push(group);
    }
    group.items.push({ session, when: whenIn(title, session.updatedAt, now) });
  };
  // Fijadas primero; el resto ya viene por recencia, así los grupos salen en orden.
  for (const session of sorted) if (session.pinned) add("Fijadas", session);
  for (const session of sorted) if (!session.pinned) add(groupOf(session.updatedAt, now), session);
  return groups;
}
