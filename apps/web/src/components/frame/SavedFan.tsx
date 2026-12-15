"use client";

import { useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { FanCards } from "@/components/kit/FanCards";
import { useChatStore } from "@/features/chat/store";
import { eventsRangeForDay, localDayKey, UPCOMING_DAYS } from "./eventsRange";

/**
 * El abanico «Lo que guardo» de Vos: los eventos de las próximas dos semanas, las
 * charlas y la memoria. Vive aparte de `DefaultSlots` porque `expandAll` trae el
 * polyfill de fechas; `DefaultFan` lo carga con `lazy`.
 */
export function SavedFan() {
  const router = useRouter();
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
  return (
    <FanCards
      title="Lo que guardo"
      cards={[
        {
          id: "agenda",
          title:
            upcoming === 1
              ? `1 evento en ${UPCOMING_DAYS} días`
              : `${upcoming} eventos en ${UPCOMING_DAYS} días`,
          sub: "Ver la agenda",
          onClick: () => router.push("/agenda"),
        },
        {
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
