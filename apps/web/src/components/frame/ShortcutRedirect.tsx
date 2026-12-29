"use client";

import { AUTO_MODE } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useNewChatMode } from "@/features/chat/autoMode";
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
 * mandar nada. Reemplaza la ruta: «atrás» no vuelve acá a abrir otra.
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
    const id = mode === AUTO_MODE ? createSession(activeMode, { auto: true }) : createSession(mode);
    router.replace(`/chat/${id}?q=${encodeURIComponent("Recordame ")}`);
  }, [activeMode, createSession, mode, router]);
  return null;
}
