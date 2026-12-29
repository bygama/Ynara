"use client";

import { useRouter } from "next/navigation";
import { lazy, Suspense } from "react";
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { StackCards } from "@/components/kit/StackCards";
import { useNewChatMode } from "@/features/chat/autoMode";
import { useStartChat } from "@/features/chat/useStartChat";
import { useFrameActions } from "./FrameContext";
import { reminderMode } from "./reminderMode";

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
          onClick: () => startChat(reminderMode(mode), "Recordame "),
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

// «Lo que guardo» cuenta los eventos con las series expandidas: `expandAll` trae el
// polyfill de fechas y `rrule-temporal`. Va en su propio módulo, cargado aparte, para
// que eso no baje en las pantallas que no lo usan (Chat, Memoria, Buscar).
const SavedFan = lazy(() => import("./SavedFan").then((m) => ({ default: m.SavedFan })));

/** En Vos, lo que Ynara guarda, con acceso a cada lugar; en el resto, atajos. */
export function DefaultFan({ section }: { section: string | null }) {
  const router = useRouter();
  const startChat = useStartChat();
  const mode = useNewChatMode();
  if (section === null)
    return (
      <Suspense fallback={null}>
        <SavedFan />
      </Suspense>
    );
  return (
    <FanCards
      title="Atajos"
      action={{ label: "Nueva charla", icon: "nuevo", onClick: () => startChat(mode) }}
      cards={[
        { id: "hoy", title: "Hoy", onClick: () => router.push("/hoy") },
        { id: "agenda", title: "Agenda", onClick: () => router.push("/agenda") },
        { id: "memoria", title: "Memoria", onClick: () => router.push("/memoria") },
      ]}
    />
  );
}
