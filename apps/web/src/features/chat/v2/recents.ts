import { CHAT_STOPPED_CODE, chatResendRejected } from "@ynara/shared-schemas";
import { MODE_BY_ID } from "@/components/ui/modes";
import { conversationTitle } from "../sessionTitle";
import type { ChatSessionMeta, ChatUiMessage } from "../store";

/** Una conversación como la muestran el inicio, la pila y el historial. */
export type RecentConversation = {
  id: string;
  title: string;
  /** «Vida · Ayer»: el modo y cuándo se tocó; antes, si el último turno quedó sin terminar. */
  sub: string;
  /** «Ayer»: solo el cuándo, para la franja de las cartas de atrás de la pila. */
  when: string;
  /** Cuántos mensajes tiene (la de atrás de la pila lo dice). */
  count: number;
  updatedAt: number;
  pinned: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY = new Intl.DateTimeFormat("es-AR", { weekday: "long" });
const DAY_MONTH = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "short" });

/** «Hoy», «Ayer», «Martes» (en la semana) o «8 dic». */
export function relativeDay(then: number, now: number): string {
  const a = new Date(then);
  const b = new Date(now);
  const days = Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
      Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) /
      DAY_MS,
  );
  if (days <= 0) return "Hoy";
  if (days === 1) return "Ayer";
  if (days < 7) {
    const day = WEEKDAY.format(a);
    return day.charAt(0).toUpperCase() + day.slice(1);
  }
  return DAY_MONTH.format(a).replaceAll(".", "");
}

/**
 * Lo que dice la fila de una charla si su último turno no terminó bien: puede fallar con la
 * persona en otra pantalla. Lo que detuvo ella no cuenta.
 */
export function unfinishedMark(list: readonly ChatUiMessage[] | undefined): string | null {
  const last = list?.at(-1);
  if (!last) return null;
  if (last.role === "user") {
    const failed =
      last.status === "error" &&
      last.errorCode !== CHAT_STOPPED_CODE &&
      !chatResendRejected(last.errorCode);
    return failed ? "Sin respuesta" : null;
  }
  return last.status === "error" || (last.status === "canceled" && last.leftScreen)
    ? "Respuesta incompleta"
    : null;
}

/**
 * Las charlas con algo adentro, la más reciente primero. Las vacías (una
 * que se abrió y no se usó) no cuentan: el historial no acumula «Nueva
 * conversación».
 */
export function recentConversations(
  sessions: Record<string, ChatSessionMeta>,
  messages: Record<string, ChatUiMessage[]>,
  now: number,
): RecentConversation[] {
  return Object.values(sessions)
    .filter((s) => (messages[s.id]?.length ?? 0) > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((s) => ({
      id: s.id,
      title: conversationTitle(s, messages[s.id]) ?? "Charla",
      sub: [
        ...[unfinishedMark(messages[s.id])].filter(Boolean),
        MODE_BY_ID[s.mode]?.label ?? s.mode,
        relativeDay(s.updatedAt, now),
      ].join(" · "),
      when: relativeDay(s.updatedAt, now),
      count: messages[s.id]?.length ?? 0,
      updatedAt: s.updatedAt,
      pinned: Boolean(s.pinned),
    }));
}
