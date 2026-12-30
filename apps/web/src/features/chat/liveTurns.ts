import { parseRetryAfter } from "@ynara/core/api";
import { isInFlight, savedTextAfterRefusal, TURN_BEAT_MS } from "@ynara/core/features/chat";
import {
  AUTO_MODE,
  CHAT_RATE_LIMITED_CODE,
  CHAT_SESSION_ENDED_CODE,
  CHAT_SESSION_HEADER,
  CHAT_SESSION_NOT_FOUND_CODE,
  CHAT_TURN_NOT_REPLACEABLE_CODE,
  type ChatRequest,
  createSseParser,
  SseParseError,
} from "@ynara/shared-schemas";
import { applyAuthHeader, notifyUnauthorized, tryRefreshSession } from "@/lib/api";
import { extractErrorCode } from "@/lib/chat";
import { env } from "@/lib/env";
import { useUserStore } from "@/stores/user";
import { useBackendSessionStore } from "./backendSessions";
import { OTHER_TAB_CODE, OTHER_TURN_CODE } from "./constants";
import { useChatStore } from "./store";

/**
 * Los turnos del chat en curso, uno por conversación. Viven acá y no en la
 * pantalla: salir del chat no corta la respuesta, que sigue llegando al store, y
 * al volver la pantalla la encuentra entera o la sigue en vivo y la puede
 * detener (`useChatStream`).
 *
 * Transporte: `fetch` crudo + `ReadableStream` (no `api.post`, que consume el
 * body entero). El wire SSE lo lee el parser compartido (`createSseParser`).
 *
 * Ciclo de vida del mensaje (atómico en el store):
 *  - `startAssistantStream` ANTES del fetch: cierra el user optimista y crea
 *    el placeholder de assistant en "streaming". Se hace de entrada (no al
 *    primer token) para que el usuario vea la respuesta en curso de inmediato.
 *  - token → `appendStreamDelta`; discard → `discardStreamText` (el texto
 *    previo a una tool, ADR-040); done → `finishAssistantStream({actions})`;
 *    error (SSE o no-ok) → `failAssistantStream(code)`.
 *
 * Un turno se corta solo por cuatro cosas: la persona lo detiene (`stopTurn`), la
 * página se va (`settleOnLeave`), su conversación deja de existir (se borró, o se
 * cerró la sesión) o la cuenta cambia. En las dos últimas no se guarda nada de lo
 * que llegó.
 */

/**
 * Cómo terminó un `startTurn`. `started: false` si no arrancó (ya había uno en
 * curso en esa conversación). `finishReason` es el del evento `done` real
 * (`"stop"` si el backend no lo seteó), o `null` si el stream no llegó a un
 * `done`: error, cancelación o un corte sin cierre (la respuesta puede estar
 * truncada).
 */
export type ChatStreamOutcome = { started: boolean; finishReason: string | null };

const NOT_STARTED: ChatStreamOutcome = { started: false, finishReason: null };

/**
 * Un turno en curso. Guarda el controller Y el id del assistant destino, para
 * que detenerlo targetee ESE mensaje por id.
 *
 * `accepted`: el backend contestó 200 y abrió el stream. Desde ahí el turno
 * sigue y se guarda aunque el cliente corte (`_chat_stream.py`, decisión 3).
 * `savedIn`: la sesión del backend donde queda, de la cabecera del 200
 * (`X-Chat-Session-Id`). En «Automático» el clasificador puede abrir otra
 * sesión y en un chat nuevo todavía no hay: si se corta antes del `done`,
 * es lo único que dice dónde quedó. `null` si el backend no la mandó.
 * Antes del 200, mientras no se sabe si el backend recibió el pedido, es la
 * sesión a la que salió, o la que pidió crear (`new_session_id`).
 */
type LiveTurn = {
  controller: AbortController;
  assistantId: string;
  accepted: boolean;
  savedIn: string | null;
  /** Avisa a las otras pestañas que el turno sigue. */
  beat: ReturnType<typeof setInterval>;
};

const turns = new Map<string, LiveTurn>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Para `useSyncExternalStore`: avisa cuando un turno arranca o termina. */
export function subscribeToTurns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Si la conversación tiene un turno en curso. */
export function hasLiveTurn(sessionId: string): boolean {
  return turns.has(sessionId);
}

/**
 * Corta el turno si su conversación desaparece del store (se borró acá o en otra
 * pestaña, o se cerró la sesión) o si cambia la cuenta: lo que quede por llegar
 * es de quien preguntó, y un reintento saldría con el token de otra persona.
 */
function watchOwner(sessionId: string, turn: LiveTurn): () => void {
  const { controller, assistantId } = turn;
  const { userId } = useUserStore.getState();
  const unwatchChat = useChatStore.subscribe((state) => {
    if (!state.sessions[sessionId]) controller.abort();
  });
  const unwatchUser = useUserStore.subscribe((state) => {
    if (state.userId === userId || controller.signal.aborted) return;
    controller.abort();
    // Quien cambia la cuenta vacía las charlas. Si esta sigue acá, no queda
    // colgada en curso; lo que llegó de la respuesta no se guarda.
    const chat = useChatStore.getState();
    if (!chat.sessions[sessionId]) return;
    chat.discardStreamText(sessionId, assistantId);
    chat.cancelAssistantStream(sessionId, assistantId);
  });
  return () => {
    unwatchChat();
    unwatchUser();
  };
}

/** Saca el turno de los que están en curso, si sigue siendo ese. */
function release(sessionId: string, turn: LiveTurn): void {
  clearInterval(turn.beat);
  if (turns.get(sessionId) !== turn) return;
  turns.delete(sessionId);
  notify();
}

/** Si la respuesta del turno todavía está abierta en el hilo. */
function isOpen(sessionId: string, { assistantId }: LiveTurn): boolean {
  const list = useChatStore.getState().messages[sessionId];
  return list?.find((m) => m.id === assistantId)?.status === "streaming";
}

/**
 * El motivo de un 429 sin código: el backend responde de a un turno por persona, y puede haber
 * otro en curso en otra charla (acá o en otra pestaña) o en esta misma, en otra pestaña.
 */
function busyCode(sessionId: string, { assistantId }: LiveTurn, userMessageId: string): string {
  const { messages } = useChatStore.getState();
  const own = [assistantId, userMessageId];
  if (messages[sessionId]?.some((m) => isInFlight(m) && !own.includes(m.id))) return OTHER_TAB_CODE;
  return Object.entries(messages).some(([id, list]) => id !== sessionId && list.some(isInFlight))
    ? OTHER_TURN_CODE
    : CHAT_RATE_LIMITED_CODE;
}

/**
 * La respuesta se cortó acá, pero el backend la termina y la guarda. Con texto queda
 * incompleta, para seguirla; sin texto, la pregunta queda para mandarla de nuevo.
 */
function leaveCut(sessionId: string, { assistantId, accepted, savedIn }: LiveTurn): void {
  const chat = useChatStore.getState();
  const shown = chat.messages[sessionId]?.find((m) => m.id === assistantId)?.text;
  if (shown) chat.cancelAssistantStream(sessionId, assistantId, { left: true });
  else chat.failAssistantStream(sessionId, assistantId, undefined, { accepted, savedIn });
}

/**
 * La página se va: los turnos en curso quedan asentados en lo guardado, así ni esta
 * pestaña al recargar ni otra los muestran respondiendo sin que nadie los siga. Una que
 * el navegador guarda para volver (`persisted`) no se va.
 */
function settleOnLeave(event: PageTransitionEvent): void {
  if (event.persisted) return;
  for (const [sessionId, turn] of turns) {
    leaveCut(sessionId, turn);
    turn.controller.abort();
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", settleOnLeave);

/**
 * El id con que un pedido sin `session_id` abre una sesión del backend (`new_session_id`): la
 * primera de la charla, o la de otro modo elegido a mano. Nada si la charla es de antes de
 * que hubiera id, si ya es la que sigue, o si ese modo todavía no salió (`startTurn` se lo pone).
 */
export function firstBackendIdOf(sessionId: string): string | undefined {
  const id = useChatStore.getState().sessions[sessionId]?.firstBackendId;
  return id === useBackendSessionStore.getState().getBackendSessionId(sessionId) ? undefined : id;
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

const bearerOf = (headers: Headers): string | null =>
  headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;

/**
 * Abre un turno para `req`. `userMessageId` es el id del mensaje optimista del
 * usuario (de `appendUserMessage`) que se cierra al arrancar. No-op si la
 * conversación ya tiene uno en curso (devuelve `started: false`).
 */
export async function startTurn(
  sessionId: string,
  req: ChatRequest,
  userMessageId: string,
): Promise<ChatStreamOutcome> {
  // Todo este tramo es sincrónico (no hay `await` hasta el fetch): dos envíos en
  // el mismo tick no pueden pasar los dos, y el turno queda registrado antes de
  // cualquier punto donde se lo pueda detener.
  if (turns.has(sessionId)) return NOT_STARTED;
  const chat = useChatStore.getState();
  const assistantId = chat.startAssistantStream(sessionId, userMessageId);
  const turn: LiveTurn = {
    controller: new AbortController(),
    assistantId,
    accepted: false,
    savedIn: null,
    beat: setInterval(() => chat.keepStreamAlive(sessionId, assistantId), TURN_BEAT_MS),
  };
  const { signal } = turn.controller;
  const unsure = chat.messages[sessionId]?.find((m) => m.id === userMessageId)?.resendUnsure;
  turns.set(sessionId, turn);
  const unwatch = watchOwner(sessionId, turn);
  notify();

  const url = `${env.NEXT_PUBLIC_API_URL}/v1/chat/stream`;
  const parser = createSseParser();
  // Hoisteado fuera del try para poder liberarlo en `finally` en cualquier
  // path de salida (incluido el happy path, que si no dejaría el body sin
  // drenar y el reader bloqueado en servidores keep-alive).
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  // Solo lo setea un `done` real: un EOF sin `done` deja `null`.
  let finishReason: string | null = null;
  const outcome = (): ChatStreamOutcome => ({ started: true, finishReason });
  /** El token con el que salió el último envío. */
  let bearer: string | null = null;
  /**
   * Manda el pedido. Si se corta sin respuesta, o contesta el proxy porque el backend tarda
   * (502 y 504), el turno pudo correr igual: queda anotado en qué sesión (`savedIn`). Un error
   * del propio backend antes del 200 revierte todo.
   */
  const post = async (body: ChatRequest, token?: string): Promise<Response> => {
    turn.savedIn = body.session_id ?? body.new_session_id ?? null;
    const headers = buildStreamHeaders(url);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    bearer = bearerOf(headers);
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (response.status !== 502 && response.status !== 504) turn.savedIn = null;
    return response;
  };

  /** El pedido con el id de la sesión que va a abrir. */
  const named = (body: ChatRequest): ChatRequest => {
    if (body.session_id) return body;
    // Con sesión y sin `session_id`: se eligió otro modo a mano, y el backend abre una más.
    const another = useBackendSessionStore.getState().getBackendSessionId(sessionId) !== null;
    const id =
      firstBackendIdOf(sessionId) ?? (another ? chat.renewFirstBackendId(sessionId) : undefined);
    return id ? { ...body, new_session_id: id } : body;
  };

  try {
    const sent = named(req);
    let response = await post(sent);

    // Después de cada espera: si se cortó mientras tanto (se detuvo, se borró
    // la charla, cambió la cuenta), ni se reintenta ni se escribe nada.
    signal.throwIfAborted();

    if (response.status === 401) {
      const refreshedToken = await tryRefreshSession();
      signal.throwIfAborted();
      if (refreshedToken) response = await post(sent, refreshedToken);
      if (response.status === 401) {
        const rejected = bearer;
        await notifyUnauthorized(rejected);
        signal.throwIfAborted();
        // La sesión sigue con otro token (se cambió la contraseña en el medio): uno más, con ese.
        const current = bearerOf(buildStreamHeaders(url));
        if (current !== null && current !== rejected) response = await post(sent);
      }
    }

    // El body de un error se lee una sola vez: el de los dos casos de abajo, si
    // se leyó y no se reintentó, es el que se mapea más abajo.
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
    // Un 409 sin código: esa sesión está en otro modo, el que eligió «Automático» en un
    // turno que se cortó antes de decirlo. Tampoco se puede seguir, y el pedido abre otra,
    // con un id nuevo: el pendiente, si hay, puede ser de un intento en otro modo.
    if (req.session_id && (response.status === 404 || response.status === 409)) {
      errorBody = response.json().catch(() => null);
      const code = extractErrorCode(await errorBody);
      signal.throwIfAborted();
      const otherMode = response.status === 409 && code === undefined;
      if (otherMode || (response.status === 404 && code === CHAT_SESSION_NOT_FOUND_CODE)) {
        errorBody = null;
        useBackendSessionStore.getState().forgetBackendSessionId(sessionId);
        if (otherMode) chat.renewFirstBackendId(sessionId);
        const { drop_last_turns: _drop, replace_stopped: _replace, ...fresh } = req;
        response = await post(named({ ...fresh, session_id: null }));
      }
    }
    // Lo mismo con el id que eligió la charla: es de otra persona (404), o esa
    // sesión existe por un intento que se cortó y ya cerró o está en otro modo
    // (409). Con otro id, el pedido sale una vez más como un mensaje cualquiera.
    if (sent.new_session_id && (response.status === 404 || response.status === 409)) {
      errorBody = response.json().catch(() => null);
      const code = extractErrorCode(await errorBody);
      signal.throwIfAborted();
      const unusable =
        response.status === 409
          ? code !== CHAT_TURN_NOT_REPLACEABLE_CODE
          : code === CHAT_SESSION_NOT_FOUND_CODE;
      if (unusable) {
        errorBody = null;
        const { replace_stopped: _replace, ...fresh } = sent;
        response = await post({ ...fresh, new_session_id: chat.renewFirstBackendId(sessionId) });
      }
    }
    // 409 `session_ended` al reemplazar un turno que no se sabe si llegó
    // (`resendUnsure`): esa sesión ya cerró, así que no hay nada que cambiar
    // ahí. Sale como un mensaje cualquiera, y el backend abre otra.
    if (response.status === 409 && req.session_id && req.replace_stopped && unsure) {
      errorBody ??= response.json().catch(() => null);
      const ended = extractErrorCode(await errorBody) === CHAT_SESSION_ENDED_CODE;
      signal.throwIfAborted();
      if (ended) {
        errorBody = null;
        const { replace_stopped: _replace, ...fresh } = req;
        response = await post(fresh);
      }
    }

    if (!response.ok || !response.body) {
      // Error del transporte: leemos el body (json si lo hay) y mapeamos
      // su `error` a un code igual que el path no-streaming.
      // Un 429 sin código propio es el rate-limit (o el turno anterior que
      // todavía no soltó el lock): con `Retry-After`, el reintento espera.
      const body = await (errorBody ?? response.json().catch(() => null));
      signal.throwIfAborted();
      const limited = response.status === 429;
      const unnamed = limited ? busyCode(sessionId, turn, userMessageId) : undefined;
      const code = extractErrorCode(body) ?? unnamed;
      chat.failAssistantStream(sessionId, assistantId, code, {
        savedIn: turn.savedIn,
        retryAfterSeconds: limited ? parseRetryAfter(response.headers.get("Retry-After")) : null,
      });
      return outcome();
    }

    signal.throwIfAborted();
    turn.accepted = true;
    turn.savedIn = response.headers.get(CHAT_SESSION_HEADER) || null;
    const modeBefore = useChatStore.getState().sessions[sessionId]?.mode;
    const mode = req.mode === AUTO_MODE ? undefined : req.mode;
    chat.acceptAssistantStream(sessionId, userMessageId, assistantId, turn.savedIn, mode);
    // Lo que hace el `done`, ya: si el turno se corta antes, la conversación sigue en la
    // sesión donde quedó (la nueva de un chat nuevo o de un cambio de modo en
    // «Automático»), así mandar la pregunta de nuevo va ahí y lo reemplaza.
    const backend = useBackendSessionStore.getState();
    const savedBefore = backend.getBackendSessionId(sessionId);
    if (turn.savedIn !== null) backend.setBackendSessionId(sessionId, turn.savedIn);
    reader = response.body.getReader();
    const decoder = new TextDecoder();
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
          chat.appendStreamDelta(sessionId, assistantId, event.data.delta);
          textLength += event.data.delta.length;
          if (event.data.delta !== "") lastDelta = event.data.delta;
        } else if (event.type === "reasoning") {
          // Razonamiento del modelo: con el streaming real (#598) llega a medida
          // que el modelo razona, intercalado con los token y los step. Lo
          // acumulamos aparte (no toca el texto de la respuesta); la UI lo
          // muestra (o no) según el toggle display-only. No corta el stream.
          chat.appendReasoningDelta(sessionId, assistantId, event.data.delta);
        } else if (event.type === "step") {
          // Una tool del turno arranca o termina (#598, solo el nombre): la
          // cabecera dice su verbo hasta que el modelo sigue. No corta el stream.
          chat.setStreamStep(sessionId, assistantId, event.data);
          lastCallStart = textLength;
        } else if (event.type === "discard") {
          // El texto que llegó era el que el modelo escribió antes de llamar
          // una tool (ADR-040): no es la respuesta ni se guarda. Sale de la
          // vista y la cabecera vuelve a pensar hasta el `step`.
          chat.discardStreamText(sessionId, assistantId);
          textLength = 0;
          lastDelta = "";
          lastCallStart = 0;
        } else if (event.type === "done") {
          // Adoptamos el `session_id` REAL que el backend resolvió/creó: en el
          // primer turno mandamos `null` y el backend devuelve acá el id de la
          // ChatSession nueva. Guardarlo (mapeo web-local localId→backendId) es
          // lo que permite encadenar los turnos siguientes; sin esto el 2do
          // turno volvería a crear sesión (memoria/historial fragmentados).
          useBackendSessionStore.getState().setBackendSessionId(sessionId, event.data.session_id);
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
          chat.finishAssistantStream(sessionId, assistantId, {
            actions: event.data.actions,
            finishReason: event.data.finish_reason,
            mode: event.data.mode ?? mode,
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
          // El backend revierte el turno entero, también la sesión si era nueva.
          chat.failAssistantStream(sessionId, assistantId, event.data.code, {
            accepted: true,
            mode: modeBefore,
          });
          if (savedBefore === null) backend.forgetBackendSessionId(sessionId);
          else backend.setBackendSessionId(sessionId, savedBefore);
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
      signal.throwIfAborted();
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
    // EOF sin done ni error: la conexión se cerró a mitad de la respuesta.
    if (isOpen(sessionId, turn)) leaveCut(sessionId, turn);
  } catch (error) {
    // Se cortó a propósito: si lo detuvo la persona, `stopTurn` ya marcó el
    // mensaje; si la charla o la cuenta ya no están, no hay nada que marcar.
    if (signal.aborted) return outcome();
    // SseParseError u otro fallo del transporte: cerramos en error.
    const code = error instanceof SseParseError ? "stream_parse_error" : undefined;
    chat.failAssistantStream(sessionId, assistantId, code, {
      accepted: turn.accepted,
      savedIn: turn.savedIn,
    });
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
    turn.controller.abort();
    unwatch();
    release(sessionId, turn);
  }
  return outcome();
}

/**
 * Detiene el turno en curso de la conversación. No-op si no hay ninguno. Sin
 * texto, la pregunta queda detenida en el hilo y, si el backend ya había
 * aceptado el pedido (o pudo haberlo recibido), marcada para reemplazar el turno
 * que él guarda (ver `cancelAssistantStream`), y la conversación sigue en la
 * sesión donde lo guarda.
 */
export function stopTurn(sessionId: string): void {
  const turn = turns.get(sessionId);
  if (!turn || turn.controller.signal.aborted) return;
  // Se marca ANTES de abortar: el status "canceled" es del mensaje de este turno
  // y lo que quede por llegar ya no lo toca.
  useChatStore.getState().cancelAssistantStream(sessionId, turn.assistantId, {
    savedIn: turn.savedIn,
    unsure: !turn.accepted,
  });
  turn.controller.abort();
  // Ya no hay turno, aunque `startTurn` siga esperando algo que no se puede abortar (la
  // renovación del token): la charla queda libre para otro.
  release(sessionId, turn);
}
