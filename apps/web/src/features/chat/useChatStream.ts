"use client";

import type { ChatRequest } from "@ynara/shared-schemas";
import { useCallback, useSyncExternalStore } from "react";
import {
  type ChatStreamOutcome,
  hasLiveTurn,
  startTurn,
  stopTurn,
  subscribeToTurns,
} from "./liveTurns";

export type { ChatStreamOutcome } from "./liveTurns";

export type UseChatStream = {
  /** Abre un turno (`startTurn`): no-op con otro en curso en esta conversación. */
  send: (req: ChatRequest, userMessageId: string) => Promise<ChatStreamOutcome>;
  /** Detiene el turno en curso (`stopTurn`), aunque lo haya abierto otra pantalla. */
  cancel: () => void;
  /** True mientras hay un turno en curso (para el `busy` del composer). */
  isStreaming: boolean;
};

/**
 * El turno en curso de una conversación (`liveTurns.ts`). La pantalla solo lo
 * mira: desmontarla no lo corta, y la que se monta después lo encuentra andando.
 */
export function useChatStream(sessionId: string): UseChatStream {
  const isStreaming = useSyncExternalStore(
    subscribeToTurns,
    () => hasLiveTurn(sessionId),
    () => false,
  );
  const send = useCallback(
    (req: ChatRequest, userMessageId: string) => startTurn(sessionId, req, userMessageId),
    [sessionId],
  );
  const cancel = useCallback(() => stopTurn(sessionId), [sessionId]);
  return { send, cancel, isStreaming };
}
