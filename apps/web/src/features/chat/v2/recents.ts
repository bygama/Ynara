import { MODE_BY_ID } from "@/components/ui/modes";
import { conversationTitle } from "../sessionTitle";
import type { ChatSessionMeta, ChatUiMessage } from "../store";

/** Una conversación como la muestran el inicio, la pila y el historial. */
export type RecentConversation = {
  id: string;
  title: string;
  /** «Vida · Ayer»: el modo y cuándo se tocó por última vez. */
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
 * Las conversaciones con algo adentro, la más reciente primero. Las vacías (una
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
      title: conversationTitle(s, messages[s.id]) ?? "Conversación",
      sub: `${MODE_BY_ID[s.mode]?.label ?? s.mode} · ${relativeDay(s.updatedAt, now)}`,
      when: relativeDay(s.updatedAt, now),
      count: messages[s.id]?.length ?? 0,
      updatedAt: s.updatedAt,
      pinned: Boolean(s.pinned),
    }));
}
