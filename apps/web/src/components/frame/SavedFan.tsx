"use client";

import { useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { FanCards } from "@/components/kit/FanCards";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useChatStore } from "@/features/chat/store";
import { useStartChat } from "@/features/chat/useStartChat";
import { eventsRangeForDay, localDayKey, UPCOMING_DAYS } from "./eventsRange";

/**
 * El abanico «Lo que guardo» de Vos: los eventos de las próximas dos semanas, las
 * charlas y la memoria. Vive aparte de `DefaultSlots` porque `expandAll` trae el
 * polyfill de fechas; `DefaultFan` lo carga con `lazy`. Nunca muestra un cero: sin
 * eventos o sin charlas, la carta propone empezar.
 */
export function SavedFan() {
  const router = useRouter();
  const startChat = useStartChat();
  const mode = useNewChatMode();
  // Las próximas dos semanas, desde hoy a las 00:00 (estable: va en la clave del
  // cache). Sin rango el backend manda los 100 eventos más viejos.
  const today = localDayKey(new Date());
  const range = useMemo(() => eventsRangeForDay(today, 0, UPCOMING_DAYS), [today]);
  const events = useEvents(range);
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const now = Date.now();
  // Las series vuelven una sola vez, con su primer inicio: se expanden al rango.
  const upcoming = expandAll(events.data ?? [], range).filter(
    (i) => Date.parse(i.start_at) >= now,
  ).length;
  const chats = Object.keys(sessions).filter((id) => (messages[id]?.length ?? 0) > 0).length;
  const agendaCard = !events.data
    ? { title: "Tu agenda", sub: "Ver lo que viene" }
    : upcoming === 0
      ? { title: "Agendá lo que viene", sub: `Tenés libres los próximos ${UPCOMING_DAYS} días` }
      : {
          title:
            upcoming === 1
              ? `1 evento en ${UPCOMING_DAYS} días`
              : `${upcoming} eventos en ${UPCOMING_DAYS} días`,
          sub: "Ver la agenda",
        };
  return (
    <FanCards
      title="Lo que guardo"
      cards={[
        {
          id: "agenda",
          ...agendaCard,
          onClick: () => router.push("/agenda"),
        },
        chats === 0
          ? {
              id: "chat",
              title: "Empezá una charla",
              sub: "Contame qué necesitás",
              onClick: () => startChat(mode),
            }
          : {
              id: "chat",
              title: chats === 1 ? "1 charla" : `${chats} charlas`,
              sub: "Ver el chat",
              onClick: () => router.push("/chat"),
            },
        {
          id: "memoria",
          title: "Tus recuerdos",
          sub: "Ver la memoria",
          onClick: () => router.push("/memoria"),
        },
      ]}
    />
  );
}
