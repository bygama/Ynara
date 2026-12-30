import {
  applyAuthHeader,
  getBaseUrl,
  notifyUnauthorized,
  tryRefreshSession,
} from "@ynara/core/api";
import { extractErrorCode, replacesOnResend } from "@ynara/core/features/chat";
import {
  CHAT_SESSION_HEADER,
  CHAT_SESSION_NOT_FOUND_CODE,
  type ChatRequest,
  createSseParser,
  SseParseError,
} from "@ynara/shared-schemas";
import { fetch as expoFetch } from "expo/fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import { shouldEnableMocks } from "@/lib/env";
import { useBackendSessionStore } from "@/stores/backendSessions";
import { useChatStore } from "@/stores/chat";

/**
 * Hook de chat streaming (M2, mobile) — reemplaza el envío no-streaming de M1
 * por un stream token a token. Espejo del `useChatStream` de web, con dos
 * diferencias de plataforma:
 *
 * - Transporte: `expo/fetch` (WinterCG, expone `response.body` como
 *   ReadableStream; el `fetch` global de RN devuelve el body entero). El parsing
 *   del wire SSE lo hace el parser puro compartido (`createSseParser`).
 * - Mock-first: con `EXPO_PUBLIC_ENABLE_MOCKS` emite la respuesta canned por modo
 *   (de @ynara/core) troceada con delays — el mismo efecto token-a-token sin LLM.
 *   Con el flag en false pega al `POST /v1/chat/stream` real (autenticado).
 *
 * Ciclo de vida (atómico en el store): `startAssistantStream` ANTES de arrancar
 * (cierra el user optimista + crea el placeholder "streaming"); token →
 * `appendStreamDelta`; done → `finishAssistantStream({actions})`; error →
 * `failAssistantStream(code)`; cancel/unmount → `cancelAssistantStream` (conserva
 * el parcial). Un solo stream en vuelo (guard por ref).
 *
 * Si se corta, el backend termina el turno igual y lo guarda: la pregunta queda marcada con la
 * sesión, y mandarla de nuevo lo reemplaza (`replacesOnResend`), como en web.
 */

export type UseChatStream = {
  send: (req: ChatRequest, userMessageId: string) => Promise<void>;
  cancel: () => void;
  isStreaming: boolean;
};

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** El turno en vuelo. `savedIn`: la sesión donde lo guarda el backend, o donde pudo guardarlo. */
type Inflight = {
  controller: AbortController;
  assistantId: string;
  accepted: boolean;
  savedIn: string | null;
};

export function useChatStream(sessionId: string): UseChatStream {
  const startAssistantStream = useChatStore((s) => s.startAssistantStream);
  const acceptAssistantStream = useChatStore((s) => s.acceptAssistantStream);
  const appendStreamDelta = useChatStore((s) => s.appendStreamDelta);
  const appendReasoningDelta = useChatStore((s) => s.appendReasoningDelta);
  const setStreamStep = useChatStore((s) => s.setStreamStep);
  const discardStreamText = useChatStore((s) => s.discardStreamText);
  const finishAssistantStream = useChatStore((s) => s.finishAssistantStream);
  const failAssistantStream = useChatStore((s) => s.failAssistantStream);
  const cancelAssistantStream = useChatStore((s) => s.cancelAssistantStream);
  const setBackendSessionId = useBackendSessionStore((s) => s.setBackendSessionId);
  const forgetBackendSessionId = useBackendSessionStore((s) => s.forgetBackendSessionId);

  const [isStreaming, setIsStreaming] = useState(false);
  const inflightRef = useRef<Inflight | null>(null);

  const send = useCallback(
    async (req: ChatRequest, userMessageId: string): Promise<void> => {
      // Guard: un solo stream en vuelo (mutex sólido en JS single-thread, no hay
      // await entre el check y el seteo del ref).
      if (inflightRef.current) return;

      const controller = new AbortController();
      const list = useChatStore.getState().messages[sessionId] ?? [];
      const replace = replacesOnResend(list, userMessageId, req.session_id);
      const assistantId = startAssistantStream(sessionId, userMessageId);
      const turn: Inflight = { controller, assistantId, accepted: false, savedIn: null };
      inflightRef.current = turn;
      setIsStreaming(true);

      try {
        if (__DEV__ && shouldEnableMocks) {
          // Mock (solo dev): encapsulado en rama condicional de desarrollo.
          const { cannedActions, cannedReply } = await import("@ynara/core/features/chat");
          // El mock no clasifica: «auto» contesta como Vida, igual que el de web.
          const mode = req.mode === "auto" ? "vida" : req.mode;
          const full = cannedReply(mode, req.text);
          const tokens = full.match(/\S+\s*/g) ?? [full];
          for (const token of tokens) {
            await delay(45);
            if (controller.signal.aborted) return;
            appendStreamDelta(sessionId, assistantId, token);
          }
          finishAssistantStream(sessionId, assistantId, { actions: cannedActions(mode) });
          return;
        }

        // Real: POST /v1/chat/stream con expo/fetch + parser SSE compartido.
        const url = `${getBaseUrl()}/v1/chat/stream`;
        const headers = new Headers({
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        });
        applyAuthHeader(headers, url);
        const parser = createSseParser();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        // Sin respuesta, o con la del proxy (502 y 504), el turno pudo correr igual.
        const post = async (body: ChatRequest, auth: Headers) => {
          turn.savedIn = body.session_id ?? null;
          const res = await expoFetch(url, {
            method: "POST",
            headers: auth,
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (res.status !== 502 && res.status !== 504) turn.savedIn = null;
          return res;
        };

        try {
          const sent: ChatRequest = replace ? { ...req, replace_stopped: true } : req;
          let auth = headers;
          let response = await post(sent, auth);

          if (response.status === 401) {
            const refreshedToken = await tryRefreshSession();
            if (controller.signal.aborted) return;
            if (refreshedToken) {
              auth = new Headers({
                "Content-Type": "application/json",
                Accept: "text/event-stream",
                Authorization: `Bearer ${refreshedToken}`,
              });
              response = await post(sent, auth);
            }
            if (response.status === 401) {
              notifyUnauthorized();
            }
          }

          if (!response.ok || !response.body) {
            let body = await response.json().catch(() => null);
            if (controller.signal.aborted) return;
            // La sesión del turno cortado se revirtió, o ya no se puede reemplazar ahí: sale
            // una vez más como un mensaje cualquiera.
            const lost =
              response.status === 404 &&
              req.session_id &&
              extractErrorCode(body) === CHAT_SESSION_NOT_FOUND_CODE;
            if (lost) forgetBackendSessionId(sessionId);
            if (lost || (response.status === 409 && replace)) {
              response = await post(lost ? { ...req, session_id: null } : req, auth);
              body = response.ok ? null : await response.json().catch(() => null);
              if (controller.signal.aborted) return;
            }
            if (!response.ok || !response.body) {
              failAssistantStream(sessionId, assistantId, extractErrorCode(body), {
                savedIn: turn.savedIn,
              });
              return;
            }
          }

          turn.accepted = true;
          turn.savedIn = response.headers.get(CHAT_SESSION_HEADER) || null;
          acceptAssistantStream(sessionId, userMessageId, assistantId, turn.savedIn);
          if (turn.savedIn !== null) setBackendSessionId(sessionId, turn.savedIn);
          reader = response.body.getReader();
          const decoder = new TextDecoder();

          // Devuelve true si hay que cortar (done o error).
          const handle = (events: ReturnType<typeof parser.push>): boolean => {
            for (const event of events) {
              if (event.type === "token") {
                appendStreamDelta(sessionId, assistantId, event.data.delta);
              } else if (event.type === "reasoning") {
                // Razonamiento post-hoc (Camino A): llega ANTES de los token. Se
                // acumula aparte (no toca el texto de la respuesta) y NO corta el
                // stream; la UI lo muestra (o no) según el toggle display-only.
                // Espeja web: sin esta rama el `reasoning` caía al `else` y se
                // trataba como error fatal (y `event.data.code` no tipa).
                appendReasoningDelta(sessionId, assistantId, event.data.delta);
              } else if (event.type === "step") {
                // Una tool del turno arranca o termina (#598, solo el nombre): queda
                // en el mensaje (`activity`) como en web. Mobile todavía no la
                // muestra. No corta el stream.
                setStreamStep(sessionId, assistantId, event.data);
              } else if (event.type === "discard") {
                // El texto que llegó era el que el modelo escribió antes de llamar
                // una tool (ADR-040): no es la respuesta ni se guarda. Sale de la
                // vista. Espeja web.
                discardStreamText(sessionId, assistantId);
              } else if (event.type === "done") {
                // Adopta el session_id REAL que el backend creó: el 1er turno manda
                // null y el backend devuelve acá el id de la ChatSession nueva.
                // Guardarlo encadena los turnos siguientes (sin esto el backend
                // 404eaba el id local y fragmentaba la conversación). Espeja web.
                setBackendSessionId(sessionId, event.data.session_id);
                // Reenviamos finish_reason (antes se descartaba): si es "degraded"
                // (ADR-027, IA no disponible) el store compartido marca el turno
                // degradado y el bubble muestra el estado honesto. Espeja web.
                finishAssistantStream(sessionId, assistantId, {
                  actions: event.data.actions,
                  finishReason: event.data.finish_reason,
                });
                return true;
              } else {
                // El backend revierte el turno entero, también la sesión si era nueva.
                failAssistantStream(sessionId, assistantId, event.data.code, { accepted: true });
                if (!req.session_id) forgetBackendSessionId(sessionId);
                return true;
              }
            }
            return false;
          };

          let stopped = false;
          while (!stopped) {
            const { done, value } = await reader.read();
            if (done) break;
            stopped = handle(parser.push(decoder.decode(value, { stream: true })));
          }
          // Flush de bytes multibyte truncados (acentos/emojis) + bloque final.
          if (!stopped) {
            const tail = decoder.decode();
            if (tail) stopped = handle(parser.push(tail));
          }
          if (!stopped) handle(parser.flush());
          // EOF sin `done` ni `error`: la conexión se cerró a mitad. No es un final: queda lo
          // que llegó y la pregunta se puede reintentar.
          const last = useChatStore
            .getState()
            .messages[sessionId]?.find((m) => m.id === assistantId);
          if (last?.status === "streaming") {
            failAssistantStream(sessionId, assistantId, undefined, turn);
          }
        } finally {
          try {
            await reader?.cancel();
          } catch {
            // best-effort: el reader ya pudo estar liberado.
          }
        }
      } catch (error) {
        // AbortError = path de cancel (ya lo marcó cancel()); lo tragamos.
        if (error instanceof Error && error.name === "AbortError") return;
        const code = error instanceof SseParseError ? "stream_parse_error" : undefined;
        failAssistantStream(sessionId, assistantId, code, turn);
      } finally {
        controller.abort();
        inflightRef.current = null;
        setIsStreaming(false);
      }
    },
    [
      sessionId,
      startAssistantStream,
      acceptAssistantStream,
      appendStreamDelta,
      appendReasoningDelta,
      setStreamStep,
      discardStreamText,
      finishAssistantStream,
      failAssistantStream,
      setBackendSessionId,
      forgetBackendSessionId,
    ],
  );

  const cancel = useCallback(() => {
    const inflight = inflightRef.current;
    if (!inflight) return;
    // Marcar "canceled" ANTES de abortar (el abort dispara el catch que lo traga),
    // targeteando el assistant exacto de este stream por id.
    cancelAssistantStream(sessionId, inflight.assistantId, {
      savedIn: inflight.savedIn,
      unsure: !inflight.accepted,
    });
    inflight.controller.abort();
  }, [sessionId, cancelAssistantStream]);

  // Cancelar el stream en vuelo al desmontar (navegar fuera). Un cancel recreado
  // no debe re-disparar el effect: lo leemos de un ref que apunta al último.
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    return () => cancelRef.current();
  }, []);

  return { send, cancel, isStreaming };
}
