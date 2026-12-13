"use client";

import { useEvents } from "@ynara/core/features/agenda";
import { expandAll } from "@ynara/core/features/agenda/expand";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { StackCards } from "@/components/kit/StackCards";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useChatStore } from "@/features/chat/store";
import { useStartChat } from "@/features/chat/useStartChat";
import { eventsRangeForDay, localDayKey, UPCOMING_DAYS } from "./eventsRange";
import { useFrameActions } from "./FrameContext";

/**
 * Los ejemplos neutros de los huecos (demo `main.js → DEFAULT_SLOTS`): lo que se
 * ve mientras una sección no llena su rincón, su pila o su abanico con
 * `FrameSlot`. Llevan a lugares reales; ninguno reemplaza un ajuste.
 */

/** ¿La ruta lleva rincón por defecto? En Chat no: el compositor ocupa el ancho. */
export function hasDefaultCorner(section: string | null): boolean {
  return section !== "chat";
}

export function DefaultCorner() {
  const router = useRouter();
  const { openVoice, openPalette } = useFrameActions();
  const startChat = useStartChat();
  const mode = useNewChatMode();
  return (
    <CornerChips
      title="Pedile a Ynara"
      chips={[
        { id: "dia", label: "Mi día", onClick: () => router.push("/hoy") },
        { id: "semana", label: "Mi semana", onClick: () => router.push("/agenda") },
        {
          id: "recordame",
          label: "Recordame algo",
          onClick: () => startChat(mode, "Recordame algo"),
        },
        { id: "hablar", label: "Hablar", primary: true, onClick: () => openVoice() },
        { id: "buscar", label: "Buscar", onClick: () => openPalette() },
        { id: "memoria", label: "Memoria", onClick: () => router.push("/memoria") },
        { id: "charla", label: "Nueva charla", onClick: () => startChat(mode) },
        { id: "ajustes", label: "Ajustes", onClick: () => router.push("/tu") },
      ]}
    />
  );
}

export function DefaultStack() {
  const router = useRouter();
  const { openVoice } = useFrameActions();
  return (
    <StackCards
      memoryKey="ejemplo"
      label="Para empezar"
      cards={[
        {
          id: "voz",
          meta: "Ynara",
          title: "Hablá conmigo",
          sub: "Tocá el diamante y decime qué necesitás.",
          onClick: () => openVoice(),
        },
        {
          id: "agenda",
          meta: "Agenda",
          title: "Tu semana",
          sub: "Lo que viene, en orden.",
          onClick: () => router.push("/agenda"),
        },
        {
          id: "memoria",
          meta: "Memoria",
          title: "Lo que sé de vos",
          sub: "Tus recuerdos, conectados.",
          onClick: () => router.push("/memoria"),
        },
      ]}
    />
  );
}

/** En Vos, lo que Ynara guarda, con acceso a cada lugar; en el resto, atajos. */
export function DefaultFan({ section }: { section: string | null }) {
  const router = useRouter();
  const startChat = useStartChat();
  const mode = useNewChatMode();
  if (section === null) return <SavedFan />;
  return (
    <FanCards
      title="Atajos"
      action={{ label: "Nueva conversación", icon: "nuevo", onClick: () => startChat(mode) }}
      cards={[
        { id: "hoy", title: "Hoy", onClick: () => router.push("/hoy") },
        { id: "agenda", title: "Agenda", onClick: () => router.push("/agenda") },
        { id: "memoria", title: "Memoria", onClick: () => router.push("/memoria") },
      ]}
    />
  );
}

function SavedFan() {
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
