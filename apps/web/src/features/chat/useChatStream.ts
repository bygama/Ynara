"use client";

import { parseRetryAfter } from "@ynara/core/api";
import { savedTextAfterRefusal } from "@ynara/core/features/chat";
import {
  AUTO_MODE,
  CHAT_RATE_LIMITED_CODE,
  CHAT_SESSION_HEADER,
  CHAT_SESSION_NOT_FOUND_CODE,
  type ChatRequest,
  createSseParser,
  SseParseError,
} from "@ynara/shared-schemas";
import { useCallback, useEffect, useRef, useState } from "react";
import { applyAuthHeader, notifyUnauthorized, tryRefreshSession } from "@/lib/api";
import { extractErrorCode } from "@/lib/chat";
import { env } from "@/lib/env";
import { useBackendSessionStore } from "./backendSessions";
import { useChatStore } from "./store";

/**
 * Hook de chat streaming (W3) — reemplaza la `useMutation`/`sendChatMessage`
 * no-streaming de ChatScreen por un stream token a token sobre SSE.
 *
 * Transporte: `fetch` crudo + `ReadableStream` (NO `api.post`, que consume el
 * body entero — plan §5.2). El parsing del wire SSE lo hace el parser puro
 * compartido (`createSseParser`, packages/shared-schemas), no se re-parsea acá.
 *
 * Ciclo de vida del mensaje (atómico en el store):
 *  - `startAssistantStream` ANTES del fetch: cierra el user optimista y crea
 *    el placeholder de assistant en "streaming". Se hace de entrada (no al
 *    primer token) para que el usuario vea la respuesta en curso de inmediato.
 *  - token → `appendStreamDelta`; discard → `discardStreamText` (el texto
 *    previo a una tool, ADR-040); done → `finishAssistantStream({actions})`;
 *    error (SSE o no-ok) → `failAssistantStream(code)`.
 *
 * Abort/cleanup: un `AbortController` por stream vive en un ref; `cancel()` lo
 * aborta (→ `cancelAssistantStream`, conserva el parcial) y el unmount aborta
 * también, matando fetch + reader sin leak (misma disciplina que el cleanup de
 * Lenis/rAF del repo). Un solo stream en vuelo a la vez (guard por ref).
 */

/** La conversación sigue en el store (no se borró mientras llegaba la respuesta). */
function sessionExists(sessionId: string): boolean {
  return useChatStore.getState().sessions[sessionId] !== undefined;
}

/** Headers del request de streaming, espejo de `lib/api.ts`. */
function buildStreamHeaders(url: string): Headers {
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  });
  applyAuthHeader(headers, url);
  return headers;
}

/**
 * Cómo terminó un `send`. `started: false` si no arrancó (ya había un stream
 * en vuelo). `finishReason` es el del evento `done` real (`"stop"` si el
 * backend no lo seteó), o `null` si el stream no llegó a un `done`: error,
 * cancelación o un corte sin cierre (la respuesta puede estar truncada).
 */
export type ChatStreamOutcome = { started: boolean; finishReason: string | null };

const NOT_STARTED: ChatStreamOutcome = { started: false, finishReason: null };

/** El stream en vuelo (ver `inflightRef` en `useChatStream`). */
type InflightStream = {
  controller: AbortController;
  assistantId: string;
  accepted: boolean;
  savedIn: string | null;
};

export type UseChatStream = {
  /**
   * Abre un stream para `req`. `userMessageId` es el id del mensaje optimista
   * del usuario (de `appendUserMessage`) que se cierra al arrancar el stream.
   * No-op si ya hay un stream en vuelo (devuelve `started: false`).
   */
  send: (req: ChatRequest, userMessageId: string) => Promise<ChatStreamOutcome>;
  /**
   * Aborta el stream en curso (path "canceled"). No-op si no hay ninguno. Sin
   * texto, la pregunta queda detenida en el hilo y, si el backend ya había
   * aceptado el pedido, marcada para reemplazar el turno que él guarda (ver
   * `cancelAssistantStream`), y la conversación sigue en la sesión donde lo
   * guarda. `left`: se corta porque la persona se fue.
   */
  cancel: (opts?: { left?: boolean }) => void;
  /** True mientras hay un stream abierto (para el `busy` del composer). */
  isStreaming: boolean;
};

export function useChatStream(sessionId: string): UseChatStream {
  const startAssistantStream = useChatStore((s) => s.startAssistantStream);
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
  // Stream en vuelo (null = no hay). Guarda el controller Y el id del assistant
  // destino, para que `cancel()`/unmount targeteen ESE mensaje por id (no por un
  // escaneo de status, que podría tocar un placeholder colgado de otro stream).
  // Vive en un ref para que el cleanup del unmount lo use sin re-render y para
  // servir de guard de "un solo stream a la vez".
  //
  // `accepted`: el backend contestó 200 y abrió el stream. Desde ahí el turno
  // sigue y se guarda aunque el cliente corte (`_chat_stream.py`, decisión 3).
  // `savedIn`: la sesión del backend donde queda, de la cabecera del 200
  // (`X-Chat-Session-Id`). En «Automático» el clasificador puede abrir otra
  // sesión y en un chat nuevo todavía no hay: si se corta antes del `done`,
  // es lo único que dice dónde quedó. `null` si el backend no la mandó.
  const inflightRef = useRef<InflightStream | null>(null);

  const send = useCallback(
    async (req: ChatRequest, userMessageId: string): Promise<ChatStreamOutcome> => {
      // Guard: un solo stream en vuelo. Mismo criterio que el single-mutation
      // de la versión no-streaming. No hay `await` entre este check y el seteo
      // de `inflightRef.current` de abajo, así que el guard es un mutex sólido
      // en JS single-thread (dos `send()` sincrónicos no pueden pasar ambos).
      if (inflightRef.current) return NOT_STARTED;

      const controller = new AbortController();
      // Placeholder de assistant ANTES del fetch (affordance optimista). Todo
      // este tramo es sincrónico (no hay await hasta el fetch), así que el id
      // queda en el ref antes de cualquier punto de cancel.
      const assistantId = startAssistantStream(sessionId, userMessageId);
      const inflight: InflightStream = {
        controller,
        assistantId,
        accepted: false,
        savedIn: null,
      };
      inflightRef.current = inflight;
      setIsStreaming(true);

      const url = `${env.NEXT_PUBLIC_API_URL}/v1/chat/stream`;
      const parser = createSseParser();
      // Hoisteado fuera del try para poder liberarlo en `finally` en cualquier
      // path de salida (incluido el happy path, que si no dejaría el body sin
      // drenar y el reader bloqueado en servidores keep-alive).
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      // Solo lo setea un `done` real: un EOF sin `done` deja `null`.
      let finishReason: string | null = null;
      const outcome = (): ChatStreamOutcome => ({ started: true, finishReason });

      try {
        let response = await fetch(url, {
          method: "POST",
          headers: buildStreamHeaders(url),
          body: JSON.stringify(req),
          signal: controller.signal,
        });

        if (response.status === 401) {
          const refreshedToken = await tryRefreshSession();
          if (controller.signal.aborted) return outcome();
          if (refreshedToken) {
            const retryHeaders = buildStreamHeaders(url);
            retryHeaders.set("Authorization", `Bearer ${refreshedToken}`);
            response = await fetch(url, {
              method: "POST",
              headers: retryHeaders,
              body: JSON.stringify(req),
              signal: controller.signal,
            });
          }
          if (response.status === 401) {
            notifyUnauthorized();
          }
        }

        // El body de un error se lee una sola vez: el del 404 de abajo, si se
        // leyó y no se reintentó, es el que se mapea más abajo.
        let errorBody: Promise<unknown> | null = null;
        // 404 `session_not_found` con `session_id`: la sesión del backend ya no
        // existe. Pasa si la conversación adoptó la de un turno detenido (la
        // cabecera del 200) y ese turno se revirtió después: en un chat nuevo,
        // la sesión no llegó a guardarse. Sin este camino, cada mensaje
        // siguiente daría 404. Se olvida el mapeo y el pedido sale una vez
        // más, sin sesión (el backend abre otra) y sin reemplazar nada: no hay
        // turnos que olvidar ahí. Solo con ese código: otro 404 (un proxy
        // durante un deploy) no dice que la sesión falte, y olvidarla partiría
        // la conversación.
        if (response.status === 404 && req.session_id) {
          errorBody = response.json().catch(() => null);
          if (extractErrorCode(await errorBody) === CHAT_SESSION_NOT_FOUND_CODE) {
            errorBody = null;
            forgetBackendSessionId(sessionId);
            const { drop_last_turns: _drop, replace_stopped: _replace, ...fresh } = req;
            response = await fetch(url, {
              method: "POST",
              headers: buildStreamHeaders(url),
              body: JSON.stringify({ ...fresh, session_id: null }),
              signal: controller.signal,
            });
          }
        }

        if (!response.ok || !response.body) {
          // Error del transporte: leemos el body (json si lo hay) y mapeamos
          // su `error` a un code igual que el path no-streaming.
          // Un 429 sin código propio es el rate-limit (o el turno anterior que
          // todavía no soltó el lock): con `Retry-After`, el reintento espera.
          const body = await (errorBody ?? response.json().catch(() => null));
          const limited = response.status === 429;
          const code = extractErrorCode(body) ?? (limited ? CHAT_RATE_LIMITED_CODE : undefined);
          failAssistantStream(sessionId, assistantId, code, {
            retryAfterSeconds: limited
              ? parseRetryAfter(response.headers.get("Retry-After"))
              : null,
          });
          return outcome();
        }

        inflight.accepted = true;
        inflight.savedIn = response.headers.get(CHAT_SESSION_HEADER) || null;
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let failed = false;
        // Para un turno rechazado (`content_filter`): cuánto texto había al
        // llegar el último `step` (la llamada rechazada viene después de la
        // última tool) y el último `token` (el acuse o el respaldo, que sale
        // entero). Ver `savedTextAfterRefusal`.
        let textLength = 0;
        let lastCallStart = 0;
        let lastDelta = "";

        const handle = (events: ReturnType<typeof parser.push>): boolean => {
          // Devuelve true si hay que cortar (error o done).
          for (const event of events) {
            if (event.type === "token") {
              appendStreamDelta(sessionId, assistantId, event.data.delta);
              textLength += event.data.delta.length;
              if (event.data.delta !== "") lastDelta = event.data.delta;
            } else if (event.type === "reasoning") {
              // Razonamiento del modelo: con el streaming real (#598) llega a medida
              // que el modelo razona, intercalado con los token y los step. Lo
              // acumulamos aparte (no toca el texto de la respuesta); la UI lo
              // muestra (o no) según el toggle display-only. No corta el stream.
              appendReasoningDelta(sessionId, assistantId, event.data.delta);
            } else if (event.type === "step") {
              // Una tool del turno arranca o termina (#598, solo el nombre): la
              // cabecera dice su verbo hasta que el modelo sigue. No corta el stream.
              setStreamStep(sessionId, assistantId, event.data);
              lastCallStart = textLength;
            } else if (event.type === "discard") {
              // El texto que llegó era el que el modelo escribió antes de llamar
              // una tool (ADR-040): no es la respuesta ni se guarda. Sale de la
              // vista y la cabecera vuelve a pensar hasta el `step`.
              discardStreamText(sessionId, assistantId);
              textLength = 0;
              lastDelta = "";
              lastCallStart = 0;
            } else if (event.type === "done") {
              // Adoptamos el `session_id` REAL que el backend resolvió/creó: en el
              // primer turno mandamos `null` y el backend devuelve acá el id de la
              // ChatSession nueva. Guardarlo (mapeo web-local localId→backendId) es
              // lo que permite encadenar los turnos siguientes; sin esto el 2do
              // turno volvería a crear sesión (memoria/historial fragmentados).
              // Una charla que se borró con la respuesta en camino no vuelve a
              // anotar su sesión: si la persona deshace, vuelve la que tenía.
              if (sessionExists(sessionId)) setBackendSessionId(sessionId, event.data.session_id);
              finishReason = event.data.finish_reason ?? "stop";
              // Un rechazo del proveedor (ADR-031 D7): el parcial que se mostró no
              // se guardó. Queda lo que guardó el backend, así la conversación es
              // la misma al volver a abrirla y la que ve el modelo en el turno
              // siguiente.
              const shown = useChatStore
                .getState()
                .messages[sessionId]?.find((m) => m.id === assistantId)?.text;
              const saved =
                finishReason === "content_filter" && shown !== undefined
                  ? savedTextAfterRefusal(shown, lastCallStart, lastDelta)
                  : undefined;
              // Pasamos `finish_reason` (antes se descartaba): si es "degraded"
              // (ADR-027, IA no disponible) el store marca el turno degradado y
              // la UI muestra un estado honesto en vez de la respuesta enlatada.
              //
              // `mode`: el modo que respondió (ADR-035). Con `"auto"` lo eligió
              // el backend, y si es otro que el de la sesión, el `session_id` de
              // arriba ya es el de la sesión nueva: la conversación local sigue
              // siendo una. Un backend anterior no lo manda: con un modo
              // explícito, es el pedido.
              finishAssistantStream(sessionId, assistantId, {
                actions: event.data.actions,
                finishReason: event.data.finish_reason,
                mode: event.data.mode ?? (req.mode === AUTO_MODE ? undefined : req.mode),
                // Del pedido, no de la sesión: la persona pudo cambiar el modo
                // mientras llegaba la respuesta.
                auto: req.mode === AUTO_MODE,
                // Dónde quedó guardada: repetir o editar solo olvidan turnos
                // de la sesión actual (`resendPlan`).
                backendSessionId: event.data.session_id,
                text: saved,
                // «Tenía a mano N recuerdos»: solo capa y referencia (el texto se
                // pide al desplegar). Un backend anterior manda `[]`.
                memoryRefs: event.data.memory_refs,
              });
              return true;
            } else {
              failAssistantStream(sessionId, assistantId, event.data.code, { accepted: true });
              failed = true;
              return true;
            }
          }
          return false;
        };

        let stopped = false;
        while (!stopped) {
          // El read es secuencial por diseño: cada `await reader.read()` devuelve
          // el SIGUIENTE chunk del MISMO stream SSE (depende del cursor del read
          // anterior). No son llamadas independientes; no se pueden paralelizar.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          stopped = handle(parser.push(chunk));
        }
        // Flush del decoder: si el stream cortó en medio de un codepoint
        // multibyte (truncado/abortado), esos bytes quedaron en el buffer
        // interno del decoder. Sin este flush final se perderían (relevante
        // para acentos/emojis del producto en español).
        if (!stopped) {
          const tail = decoder.decode();
          if (tail) stopped = handle(parser.push(tail));
        }
        // Bloque final sin `\n\n` de cierre (p. ej. el done pegado al EOF).
        if (!stopped) {
          handle(parser.flush());
        }
        // Si el loop terminó (EOF) sin done ni error explícito, el placeholder
        // queda en "streaming"; lo cerramos para no dejarlo colgado.
        if (!failed) {
          const last = useChatStore
            .getState()
            .messages[sessionId]?.find((m) => m.id === assistantId);
          if (last?.status === "streaming") {
            finishAssistantStream(sessionId, assistantId);
          }
        }
      } catch (error) {
        // AbortError = path de cancel: ya lo maneja `cancel()` vía
        // cancelAssistantStream, lo tragamos.
        if (error instanceof DOMException && error.name === "AbortError") {
          return outcome();
        }
        // SseParseError u otro fallo del transporte: cerramos en error.
        const code = error instanceof SseParseError ? "stream_parse_error" : undefined;
        failAssistantStream(sessionId, assistantId, code, { accepted: inflight.accepted });
      } finally {
        // Teardown en TODOS los paths de salida (incluido el happy path tras el
        // `done`): cancelamos el reader para liberar el body y devolver la
        // conexión al pool —si no, un servidor keep-alive deja el reader
        // bloqueado y la conexión colgada. El abort es idempotente y no-op una
        // vez que el stream terminó.
        try {
          await reader?.cancel();
        } catch {
          // El reader ya pudo estar liberado/errored; liberar es best-effort.
        }
        controller.abort();
        inflightRef.current = null;
        setIsStreaming(false);
      }
      return outcome();
    },
    [
      sessionId,
      startAssistantStream,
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

  const cancel = useCallback(
    (opts?: { left?: boolean }): void => {
      const inflight = inflightRef.current;
      if (!inflight) return;
      // Marcamos canceled ANTES de abortar: el abort dispara el catch (AbortError)
      // que lo traga, así el status "canceled" no se pisa. Targeteamos el assistant
      // exacto de ESTE stream por id (no por escaneo de status), para no tocar un
      // placeholder colgado de un stream anterior de la misma sesión.
      const savedIn = inflight.accepted ? inflight.savedIn : null;
      cancelAssistantStream(sessionId, inflight.assistantId, {
        savedIn,
        left: opts?.left ?? false,
      });
      // Lo que haría el `done` que no va a llegar: la conversación sigue en la
      // sesión donde quedó el turno (la nueva de un chat nuevo o de un cambio
      // de modo en «Automático»), así mandarla de nuevo va ahí y lo reemplaza.
      if (savedIn !== null && sessionExists(sessionId)) setBackendSessionId(sessionId, savedIn);
      inflight.controller.abort();
    },
    [sessionId, cancelAssistantStream, setBackendSessionId],
  );

  // Cleanup: al desmontar (navegar fuera) con un stream en vuelo, lo cancelamos
  // —marca el assistant "canceled" (status verídico: el stream se cortó porque
  // el usuario se fue) y aborta fetch + reader. Targetear por id (vía `cancel`)
  // hace esto seguro; antes solo abortábamos y dejábamos el mensaje colgado en
  // "streaming", que reaparecía como un bubble con spinner que nunca cerraba.
  // Un `cancel` recreado no debe re-disparar el effect, así que lo leemos de un
  // ref que siempre apunta al último.
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  // Deps `[]` a propósito: el effect solo debe correr al montar/desmontar. El
  // cleanup lee `cancelRef.current` (latest-ref pattern), que SIEMPRE apunta al
  // último `cancel`, así que no hay nodo stale; agregar `cancel` a deps re-correría
  // el cleanup en cada render y cancelaría el stream en vuelo por error.
  // react-doctor-disable-next-line react-doctor/exhaustive-deps
  useEffect(() => {
    return () => {
      cancelRef.current({ left: true });
    };
  }, []);

  return { send, cancel, isStreaming };
}
