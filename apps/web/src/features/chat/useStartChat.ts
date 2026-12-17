"use client";

import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useActiveModeStore } from "@/stores/mode";
import { useChatStore } from "./store";

/**
 * Lo que un arranque deja para mandar al abrir su conversación (`send`), por
 * id de sesión. En memoria y de un solo uso: un enlace con `?q=` precarga el
 * campo pero nunca manda nada por la persona.
 *
 * Vence a los `FIRST_MESSAGE_TTL_MS`: la pantalla lo toma un tick después de
 * montar, así que lo que sigue ahí pasado ese rato quedó huérfano (la
 * pantalla se desmontó antes, o no hubo sesión) y no debe mandarse al reabrir
 * la conversación mucho después.
 */
const firstMessages = new Map<string, { text: string; expiresAt: number }>();

// Holgado a propósito: cuenta desde el toque, no desde el montaje, y en un
// teléfono lento la primera carga de `/chat/[id]` puede pasar de 5 s.
export const FIRST_MESSAGE_TTL_MS = 30_000;

export function queueFirstMessage(sessionId: string, text: string) {
  firstMessages.set(sessionId, { text, expiresAt: Date.now() + FIRST_MESSAGE_TTL_MS });
}

/** El mensaje que espera la sesión, una sola vez y solo si no venció. */
export function takeFirstMessage(sessionId: string): string | undefined {
  const entry = firstMessages.get(sessionId);
  firstMessages.delete(sessionId);
  return entry && entry.expiresAt > Date.now() ? entry.text : undefined;
}

/**
 * Arranca una conversación nueva desde cualquier lado (Hoy, avisos): crea la
 * sesión en el modo dado y navega a `/chat/[id]`. Si se pasa `prefill`, lo manda
 * por `?q=` para que el composer arranque pre-cargado (sin auto-enviar; el
 * usuario revisa y manda). Convierte Hoy de tablero pasivo en launcher hacia la
 * conversación, que es donde vive el valor. Con `send`, el texto se manda al
 * abrir (los arranques de la tab Chat vacía, que en el chat vacío también
 * mandan al tocarlos).
 *
 * Arranca en «Automático» (ADR-035) salvo que la persona haya elegido un modo:
 * con `"auto"`, teñida por el modo activo hasta la primera respuesta; con un
 * modo (el de una sugerencia o un aviso de Hoy), teñida por ese. No mira si el
 * backend ofrece «Automático»: el primer ingreso no lo sabe hasta que llega el
 * catálogo, y la conversación que se abre en ese rato quedaría fija. Si el
 * backend no lo ofrece, el turno sale en el modo de la sesión (`chatTurnTarget`).
 * Con `pinned`, un modo dado queda fijo aunque la persona prefiera «Automático».
 */
export function useStartChat() {
  const router = useRouter();
  const createSession = useChatStore((s) => s.createSession);
  const activeMode = useActiveMode();
  const preferAuto = useActiveModeStore((s) => s.auto);

  return useCallback(
    (
      mode: ChatRequestMode,
      prefill?: string,
      { send = false, pinned = false }: { send?: boolean; pinned?: boolean } = {},
    ) => {
      const tint = mode === AUTO_MODE ? activeMode : mode;
      // `pinned`: sale en ese modo aunque la persona prefiera «Automático» (contarle algo
      // para que lo guarde tiene que ir a Productividad, que es la que escribe memoria).
      const id =
        mode === AUTO_MODE || (preferAuto && !pinned)
          ? createSession(tint, { auto: true })
          : createSession(tint);
      const trimmed = prefill?.trim();
      if (trimmed && send) {
        queueFirstMessage(id, trimmed);
        router.push(`/chat/${id}`);
        return;
      }
      // Un comienzo de frase («Recordame ») conserva su espacio final: la persona
      // sigue escribiendo sin agregarlo.
      const url = trimmed
        ? `/chat/${id}?q=${encodeURIComponent(prefill?.trimStart() ?? trimmed)}`
        : `/chat/${id}`;
      router.push(url);
    },
    [createSession, router, activeMode, preferAuto],
  );
}
