"use client";

import { AUTO_MODE } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useNewChatMode } from "@/features/chat/autoMode";
import { readDraft } from "@/features/chat/drafts";
import { useChatStore } from "@/features/chat/store";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useFrameActions } from "./FrameContext";
import { reminderMode } from "./reminderMode";

/** `/hablar` (acceso del ícono): abre la voz sobre Hoy. */
export function VoiceRedirect() {
  const router = useRouter();
  const { openVoice } = useFrameActions();
  useEffect(() => {
    openVoice();
    router.replace("/hoy");
  }, [openVoice, router]);
  return null;
}

/**
 * `/recordar` (acceso del ícono): una charla nueva con «Recordame » escrito, sin
 * mandar nada. Si ya había una sin usar en ese modo, esa: tocarlo varias veces no deja
 * charlas vacías. Reemplaza la ruta: «atrás» no vuelve acá a abrir otra.
 */
export function ReminderRedirect() {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const activeMode = useActiveMode();
  const mode = reminderMode(useNewChatMode());
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const { sessions, messages } = useChatStore.getState();
    const unused = Object.values(sessions).find(
      (s) =>
        messages[s.id]?.length === 0 &&
        (s.requestMode ?? s.mode) === mode &&
        !s.title &&
        !readDraft(s.id),
    );
    const id =
      unused?.id ??
      (mode === AUTO_MODE ? createSession(activeMode, { auto: true }) : createSession(mode));
    router.replace(`/chat/${id}?q=${encodeURIComponent("Recordame ")}`);
  }, [activeMode, createSession, mode, router]);
  return null;
}
