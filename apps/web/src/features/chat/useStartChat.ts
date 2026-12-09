"use client";

import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useActiveModeStore } from "@/stores/mode";
import { useChatStore } from "./store";

/**
 * Arranca una conversación nueva desde cualquier lado (Hoy, avisos): crea la
 * sesión en el modo dado y navega a `/chat/[id]`. Si se pasa `prefill`, lo manda
 * por `?q=` para que el composer arranque pre-cargado (sin auto-enviar; el
 * usuario revisa y manda). Convierte Hoy de tablero pasivo en launcher hacia la
 * conversación, que es donde vive el valor.
 *
 * Arranca en «Automático» (ADR-035) salvo que la persona haya elegido un modo:
 * con `"auto"`, teñida por el modo activo hasta la primera respuesta; con un
 * modo (el de una sugerencia o un aviso de Hoy), teñida por ese. No mira si el
 * backend ofrece «Automático»: el primer ingreso no lo sabe hasta que llega el
 * catálogo, y la conversación que se abre en ese rato quedaría fija. Si el
 * backend no lo ofrece, el turno sale en el modo de la sesión (`chatTurnTarget`).
 */
export function useStartChat() {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const activeMode = useActiveMode();
  const preferAuto = useActiveModeStore((s) => s.auto);

  return useCallback(
    (mode: ChatRequestMode, prefill?: string) => {
      const tint = mode === AUTO_MODE ? activeMode : mode;
      const id =
        mode === AUTO_MODE || preferAuto
          ? createSession(tint, { auto: true })
          : createSession(tint);
      const trimmed = prefill?.trim();
      const url = trimmed ? `/chat/${id}?q=${encodeURIComponent(trimmed)}` : `/chat/${id}`;
      router.push(url);
    },
    [createSession, router, activeMode, preferAuto],
  );
}
