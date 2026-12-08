"use client";

import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useChatStore } from "./store";

/**
 * Arranca una conversación nueva desde cualquier lado (Hoy, avisos): crea la
 * sesión en el modo dado y navega a `/chat/[id]`. Si se pasa `prefill`, lo manda
 * por `?q=` para que el composer arranque pre-cargado (sin auto-enviar; el
 * usuario revisa y manda). Convierte Hoy de tablero pasivo en launcher hacia la
 * conversación, que es donde vive el valor.
 *
 * Con `"auto"` la conversación arranca en «Automático» (ADR-035), teñida por el
 * modo activo hasta la primera respuesta.
 */
export function useStartChat() {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const activeMode = useActiveMode();

  return useCallback(
    (mode: ChatRequestMode, prefill?: string) => {
      const id =
        mode === AUTO_MODE ? createSession(activeMode, { auto: true }) : createSession(mode);
      const trimmed = prefill?.trim();
      const url = trimmed ? `/chat/${id}?q=${encodeURIComponent(trimmed)}` : `/chat/${id}`;
      router.push(url);
    },
    [createSession, router, activeMode],
  );
}
